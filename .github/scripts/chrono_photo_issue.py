#!/usr/bin/env python3
"""Apply a "chrono photo issue" to the Chronicle site.

Runs inside GitHub Actions when the repository owner opens/edits an issue from
the "연대기 사진 추가" issue form. It

  1. validates the issue fields (date / badge / caption / text / photos),
  2. downloads the uploaded issue images,
  3. converts them with the same pipeline used locally
     (exif transpose, long side 1600px JPG+WEBP 84%, 400x400 thumbs 82%,
      white-padded thumbs for extreme aspect ratios),
  4. writes album/<YYMMDD_01>/photo_NN.* and inserts a new chrono entry into
     index.html at its chronological position,
  5. commits + pushes to main, requests a GitHub Pages build if needed,
     comments the result on the issue and closes it.

Project rules honored: dates come only from the issue's explicit 날짜 field;
captions/alt contain no invented dates.
"""

from __future__ import annotations

import html
import io
import json
import os
import re
import shutil
import subprocess
import sys
import traceback
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image, ImageOps

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
except Exception:  # pragma: no cover - HEIC support is best effort
    pass


MAX_MEDIA = 20
MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024  # 30 MB per image
LONG_SIDE = 1600
THUMB_SIZE = 400

SITE_URL = "https://shiningbrackets.github.io/yuho_chronicle/"

URL_IN_MARKDOWN_IMAGE = re.compile(r"!\[[^\]]*\]\((https?://[^)\s]+|inbox/[^)\s]+)\)")
URL_IN_TAG = re.compile(
    r"<(?:img|video|source)[^>]*\ssrc=[\"'](https?://[^\"']+)[\"']", re.IGNORECASE
)
URL_BARE_ASSET = re.compile(r"(https?://github\.com/user-attachments/assets/[^\s<>\"')]+)")
URL_BARE_LINE = re.compile(r"(?m)^\s*(https?://\S+)\s*$")

VIDEO_MAGIC_SIDES = (b"ftyp", b"moov", b"mdat")
VIDEO_MAX_WIDTH = 1280
VIDEO_CRF = 26

DATE_INPUT_RE = re.compile(
    r"^(\d{2,4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})"
    r"(?:\s*(?:—|–|-|~)\s*(?:(\d{2,4})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*)?(\d{1,2}))?$"
)

ITEM_RE = re.compile(r'<li class="chrono__item[^"]*"[^>]*>.*?</li>', re.S)
ITEM_CLASS_RE = re.compile(r'^<li class="([^"]*)"')
ITEM_DATE_RE = re.compile(r'<p class="chrono__date">([^<]+)</p>')
DATE_KEY_RE = re.compile(r"(\d{2})\.(\d{2})\.(\d{2})")


class ValidationError(Exception):
    """User-facing validation problem (posted back to the issue)."""


# --------------------------------------------------------------------------
# Issue parsing
# --------------------------------------------------------------------------


def esc(value: str) -> str:
    return html.escape(value or "", quote=True)


def clean_field(value: str) -> str:
    text = (value or "").strip()
    if text.lower() in ("_no response_", "no response", "_no_response_"):
        return ""
    return text


def collapse(value: str) -> str:
    return " ".join((value or "").split())


def strip_markdown_wrappers(value: str) -> str:
    """Remove a surrounding code fence and inline backticks people paste in."""
    text = (value or "").strip()
    match = re.match(r"^`{3,}[A-Za-z0-9_+-]*[ \t]*\n?(.*?)\n?`{3,}$", text, re.S)
    if match:
        text = match.group(1)
    text = re.sub(r"`([^`]*)`", r"\1", text)
    return text.strip()


def extract_sections(body: str):
    sections = []
    title = None
    lines = []
    for line in (body or "").splitlines():
        match = re.match(r"^#{1,6}\s+(.*\S)\s*$", line)
        if match:
            if title is not None:
                sections.append((title, "\n".join(lines).strip()))
            title = match.group(1).strip()
            lines = []
        elif title is not None:
            lines.append(line)
    if title is not None:
        sections.append((title, "\n".join(lines).strip()))
    return sections


def is_allowed_attachment_url(url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(url)
    except ValueError:
        return False
    if parsed.scheme != "https":
        return False
    host = (parsed.hostname or "").lower()
    path = parsed.path or ""
    if host == "github.com":
        return path.startswith("/user-attachments/assets/") and len(path) > len("/user-attachments/assets/")
    if host in (
        "user-images.githubusercontent.com",
        "private-user-images.githubusercontent.com",
        "objects.githubusercontent.com",
    ):
        return True
    return bool(re.fullmatch(r"github-production-user-asset-[a-z0-9]+\.s3\.amazonaws\.com", host))


def extract_attachment_urls(body: str):
    """Attachment URLs in the order they appear: images, videos, bare asset links."""
    matches = []
    for pattern in (URL_IN_MARKDOWN_IMAGE, URL_IN_TAG):
        for match in pattern.finditer(body):
            matches.append((match.start(1), match.group(1)))
    for match in URL_BARE_ASSET.finditer(body):
        matches.append((match.start(1), match.group(1)))
    for match in URL_BARE_LINE.finditer(body):
        url = match.group(1)
        if "user-attachments" in url or re.search(r"\.(mp4|mov|webm)\b", url, re.IGNORECASE):
            matches.append((match.start(1), url))
    matches.sort()

    urls = []
    for _, url in matches:
        if url not in urls:
            urls.append(url)
    return urls


def normalize_date(raw: str):
    text = clean_field(raw)
    if not text:
        raise ValidationError("날짜가 비어 있습니다. 예: 26.12.25 또는 기간이면 26.12.06 - 07")
    match = DATE_INPUT_RE.match(text)
    if not match:
        raise ValidationError("날짜 형식이 올바르지 않습니다. 예: 26.12.25 또는 26.12.06 - 07")
    year_raw, month_raw, day_raw, end_year_raw, end_month_raw, end_day_raw = match.groups()
    year = int(year_raw) % 100
    month = int(month_raw)
    day = int(day_raw)
    if not 1 <= month <= 12:
        raise ValidationError("날짜의 월이 올바르지 않습니다.")
    if not 1 <= day <= 31:
        raise ValidationError("날짜의 일이 올바르지 않습니다.")
    display = f"{year:02d}.{month:02d}.{day:02d}"
    if end_day_raw:
        end_day = int(end_day_raw)
        if not 1 <= end_day <= 31:
            raise ValidationError("기간의 끝 날짜가 올바르지 않습니다.")
        if end_year_raw or end_month_raw:
            end_year = int(end_year_raw) % 100 if end_year_raw else year
            end_month = int(end_month_raw) if end_month_raw else month
            if not 1 <= end_month <= 12:
                raise ValidationError("기간의 끝 월이 올바르지 않습니다.")
            display += f" — {end_year:02d}.{end_month:02d}.{end_day:02d}"
        else:
            if end_day < day:
                raise ValidationError("기간의 끝 날짜가 시작 날짜보다 빠릅니다.")
            display += f" — {end_day:02d}"
    folder_date = f"{year:02d}{month:02d}{day:02d}"
    return display, (year, month, day), folder_date


def plain_text(fragment: str) -> str:
    """Visible text of an HTML fragment (tags stripped, entities decoded)."""
    return collapse(html.unescape(re.sub(r"<[^>]+>", "", fragment or "")))


def parse_issue_body(body: str, allow_local_inbox: bool = False) -> dict:
    fields = {"date": "", "badge": "", "badge_custom": "", "text": "", "mode": ""}

    for title, value in extract_sections(body):
        key = None
        if "추가 방식" in title:
            key = "mode"
        elif "날짜" in title:
            key = "date"
        elif "기타 배지" in title:
            key = "badge_custom"
        elif "배지" in title:
            key = "badge"
        elif "문구" in title or "내용" in title or "설명" in title:
            key = "text"
        if key and not fields[key]:
            fields[key] = clean_field(value)

    # Fallback for issues written manually as "날짜: ..." lines.
    for line in (body or "").splitlines():
        match = re.match(r"^\s*(추가\s*방식|날짜|기타\s*배지|배지|문구|내용|설명)\s*[:：]\s*(.+?)\s*$", line)
        if not match:
            continue
        name, value = match.groups()
        key = {
            "날짜": "date",
            "기타배지": "badge_custom",
            "배지": "badge",
            "문구": "text",
            "내용": "text",
            "설명": "text",
        }.get(re.sub(r"\s+", "", name), "mode")
        if not fields[key]:
            fields[key] = clean_field(value)

    date_display, date_key, folder_date = normalize_date(fields["date"])

    text = collapse(strip_markdown_wrappers(fields["text"]))
    if not text:
        raise ValidationError("문구가 비어 있습니다. 타임라인에 표시할 한 줄 설명을 적어주세요.")
    if len(text) > 300:
        raise ValidationError("문구가 너무 깁니다 (300자 이하).")

    # One description for everything: the caption is the text itself.
    caption = text

    badge = collapse(fields["badge"])
    if badge in ("없음", "기타 (직접 입력)", "기타"):
        badge = ""
    if not badge and fields["badge_custom"]:
        # Custom badge entered through the "기타 배지" field.
        badge = collapse(fields["badge_custom"])
    elif "기타" in collapse(fields["badge"]):
        badge = collapse(fields["badge_custom"])
    if badge in ("없음", "_No response_"):
        badge = ""
    if len(badge) > 40:
        raise ValidationError("배지가 너무 깁니다 (40자 이하).")

    media_urls = extract_attachment_urls(body or "")
    for url in media_urls:
        if allow_local_inbox and url.startswith("inbox/"):
            continue
        if not is_allowed_attachment_url(url):
            raise ValidationError(
                "허용되지 않는 파일 주소가 있습니다. 외부 링크 대신 사진/영상을 직접 업로드해주세요."
            )
    if len(media_urls) > MAX_MEDIA:
        raise ValidationError(f"사진/영상이 너무 많습니다 (최대 {MAX_MEDIA}개).")

    return {
        "date_display": date_display,
        "date_key": date_key,
        "folder_date": folder_date,
        "text": text,
        "caption": caption,
        "badge": badge,
        "mode": "attach" if "기존" in fields["mode"] else "new",
        "media_urls": media_urls,
    }


# --------------------------------------------------------------------------
# Image processing (mirrors the local album pipeline)
# --------------------------------------------------------------------------


def process_photo(raw: bytes, dest_stem: Path):
    image = Image.open(io.BytesIO(raw))
    image = ImageOps.exif_transpose(image)
    if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
        rgba = image.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.split()[-1])
        image = background
    elif image.mode != "RGB":
        image = image.convert("RGB")

    width, height = image.size
    long_side = max(width, height)
    if long_side > LONG_SIDE:
        scale = LONG_SIDE / long_side
        image = image.resize(
            (max(1, round(width * scale)), max(1, round(height * scale))), Image.LANCZOS
        )
    stem = str(dest_stem)
    image.save(stem + ".jpg", quality=84, optimize=True)
    image.save(stem + ".webp", quality=84, method=4)

    ratio = min(width, height) / max(width, height)
    if ratio < 0.4:
        # Wide screenshots / extreme panoramas: pad on white instead of cropping.
        canvas = Image.new("RGB", (THUMB_SIZE, THUMB_SIZE), (255, 255, 255))
        tw, th = image.size
        scale = min(THUMB_SIZE / tw, THUMB_SIZE / th)
        small = image.resize((max(1, round(tw * scale)), max(1, round(th * scale))), Image.LANCZOS)
        canvas.paste(small, ((THUMB_SIZE - small.size[0]) // 2, (THUMB_SIZE - small.size[1]) // 2))
        thumb = canvas
    else:
        thumb = ImageOps.fit(image, (THUMB_SIZE, THUMB_SIZE), Image.LANCZOS, centering=(0.5, 0.5))
    thumb.save(stem + "_thumb.jpg", quality=82)
    thumb.save(stem + "_thumb.webp", quality=82)
    return image.size


def sniff_media(raw: bytes) -> str:
    if len(raw) >= 12 and raw[4:8] == b"ftyp":
        return "video"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBM":
        return "video"
    try:
        with Image.open(io.BytesIO(raw)) as image:
            image.verify()
        return "image"
    except Exception:
        return "unknown"


def process_video(raw: bytes, dest_stem: Path) -> dict:
    """Transcode a short clip to web-friendly H.264 mp4 and grab a poster frame."""
    is_webm = raw[:4] == b"RIFF"
    is_quicktime = len(raw) >= 12 and raw[8:12] == b"qt  "
    src_path = dest_stem.parent / (dest_stem.name + "_src" + (".webm" if is_webm else ".mov" if is_quicktime else ".mp4"))
    src_path.write_bytes(raw)

    out_path = Path(str(dest_stem) + ".mp4")
    poster_path = Path(str(dest_stem) + "_poster.jpg")
    ffmpeg = shutil.which("ffmpeg")

    if not ffmpeg:
        if is_webm or is_quicktime:
            src_path.unlink(missing_ok=True)
            raise ValidationError("이 영상은 변환이 필요합니다. 서버에 ffmpeg가 없어 처리하지 못했습니다.")
        src_path.rename(out_path)
        return {"src": out_path.name, "poster": ""}

    subprocess.run(
        [
            ffmpeg, "-y", "-loglevel", "error", "-i", str(src_path),
            "-vf", f"scale='min({VIDEO_MAX_WIDTH},iw)':-2",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", str(VIDEO_CRF),
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
            "-movflags", "+faststart", str(out_path),
        ],
        check=True,
    )
    subprocess.run(
        [
            ffmpeg, "-y", "-loglevel", "error", "-ss", "0.5", "-i", str(out_path),
            "-frames:v", "1", "-vf", "scale=800:-2", str(poster_path),
        ],
        check=True,
    )
    src_path.unlink(missing_ok=True)

    thumb_name = ""
    if poster_path.exists():
        with Image.open(poster_path) as poster:
            square = ImageOps.fit(poster.convert("RGB"), (THUMB_SIZE, THUMB_SIZE), Image.LANCZOS)
        square.save(str(dest_stem) + "_thumb.jpg", quality=82)
        square.save(str(dest_stem) + "_thumb.webp", quality=82)
        thumb_name = dest_stem.name + "_thumb"

    return {
        "src": out_path.name,
        "poster": poster_path.name if poster_path.exists() else "",
        "thumb": thumb_name,
    }


# --------------------------------------------------------------------------
# index.html insertion
# --------------------------------------------------------------------------


def parse_chrono_items(markup: str):
    items = []
    for match in ITEM_RE.finditer(markup):
        block = match.group(0)
        date_match = ITEM_DATE_RE.search(block)
        key = None
        if date_match:
            key_match = DATE_KEY_RE.search(date_match.group(1))
            if key_match:
                key = tuple(int(value) for value in key_match.groups())
        class_match = ITEM_CLASS_RE.match(block)
        items.append(
            {
                "start": match.start(),
                "end": match.end(),
                "key": key,
                "is_alt": bool(class_match and "is-alt" in class_match.group(1)),
            }
        )
    return items


def build_media_anchor_lines(spec: dict, folder_rel: str, bases: list, videos: list) -> list:
    caption = spec["caption"]
    lines = []
    for index, base in enumerate(bases, 1):
        rel = f"./{folder_rel}/{base}"
        lines.append(
            f'                <a class="chrono__photo" href="{rel}.jpg" data-src="{rel}.jpg" '
            f'data-webp="{rel}.webp" data-caption="{esc(caption)}" '
            f'aria-label="{esc(caption)} 사진 {index} 원본 보기">'
        )
        lines.append("                  <picture>")
        lines.append(f'                    <source srcset="{rel}_thumb.webp" type="image/webp" />')
        lines.append(
            f'                    <img src="{rel}_thumb.jpg" alt="{esc(caption)} 사진 {index}" '
            f'width="400" height="400" loading="lazy" decoding="async" />'
        )
        lines.append("                  </picture>")
        lines.append("                </a>")
    for index, video in enumerate(videos, 1):
        rel = f"./{folder_rel}/{video['src']}"
        thumb = video.get("thumb") or video.get("poster") or ""
        if not thumb:
            continue
        poster = f' data-poster="./{folder_rel}/{video["poster"]}"' if video.get("poster") else ""
        lines.append(
            f'                <a class="chrono__photo chrono__video" href="{rel}" data-src="{rel}" '
            f'data-type="video"{poster} data-caption="{esc(caption)}" '
            f'aria-label="{esc(caption)} 영상 {index} 재생">'
        )
        lines.append("                  <picture>")
        lines.append(f'                    <source srcset="./{folder_rel}/{thumb}.webp" type="image/webp" />')
        lines.append(
            f'                    <img src="./{folder_rel}/{thumb}.jpg" alt="{esc(caption)} 영상 {index}" '
            f'width="400" height="400" loading="lazy" decoding="async" />'
        )
        lines.append("                  </picture>")
        lines.append('                  <span class="chrono__video-badge" aria-hidden="true"></span>')
        lines.append("                </a>")
    return lines


def gallery_label(spec: dict, bases: list, videos: list) -> str:
    label = []
    if bases:
        label.append(f"사진 {len(bases)}장")
    if videos:
        label.append(f"영상 {len(videos)}개")
    return esc(spec["caption"]) + (" " + "·".join(label) if label else "")


def build_media_lines(spec: dict, folder_rel: str, bases: list, videos: list) -> list:
    lines = []
    if bases or videos:
        lines.append(
            f'              <div class="chrono__gallery" role="group" aria-label="{gallery_label(spec, bases, videos)}">'
        )
        lines.extend(build_media_anchor_lines(spec, folder_rel, bases, videos))
        lines.append("              </div>")
    return lines


def build_item_block(
    spec: dict, folder_rel: str, bases: list, videos: list, is_alt: bool, number: int
) -> str:
    lines = []
    lines.append(f"          <!-- {number} -->")
    if is_alt:
        lines.append('          <li class="chrono__item is-alt reveal" data-reveal="right">')
    else:
        lines.append('          <li class="chrono__item reveal" data-reveal="left">')
    lines.append('            <div class="chrono__meta">')
    lines.append(f'              <p class="chrono__date">{esc(spec["date_display"])}</p>')
    lines.append("            </div>")
    lines.append('            <div class="chrono__body">')
    if spec.get("badge"):
        lines.append(f'              <span class="chrono__badge">{esc(spec["badge"])}</span>')
    lines.append(f'              <p class="chrono__text">{esc(spec["text"])}</p>')
    lines.extend(build_media_lines(spec, folder_rel, bases, videos))
    lines.append("            </div>")
    lines.append("          </li>")
    return "\n".join(lines)


def find_matching_item(markup: str, spec: dict):
    """An existing entry with the same date and text, so retries append instead of duplicating."""
    for item in parse_chrono_items(markup):
        if item["key"] != spec["date_key"]:
            continue
        block = markup[item["start"]:item["end"]]
        text_match = re.search(r'<p class="chrono__text">(.*?)</p>', block, re.S)
        if not text_match:
            continue
        if plain_text(text_match.group(1)) == spec["text"]:
            return item, block
    return None, None


def find_gallery_span(block: str):
    """(start, end) of the first .chrono__gallery div, matching nested divs."""
    start = block.find('<div class="chrono__gallery"')
    if start < 0:
        return None
    depth = 0
    for match in re.finditer(r"<div\b|</div>", block[start:]):
        if match.group(0) == "</div>":
            depth -= 1
            if depth == 0:
                return start, start + match.end()
        else:
            depth += 1
    return None


def describe_candidates(markup: str, spec: dict) -> list:
    """Entries that look like the target, to help the user copy an exact date/text."""
    rows = []
    for item in parse_chrono_items(markup):
        block = markup[item["start"]:item["end"]]
        date_match = ITEM_DATE_RE.search(block)
        text_match = re.search(r'<p class="chrono__text">(.*?)</p>', block, re.S)
        date = date_match.group(1).strip() if date_match else "?"
        text = plain_text(text_match.group(1)) if text_match else ""
        if item["key"] == spec["date_key"] or text.startswith(spec["text"][:8]):
            rows.append(f"- `{date}` {text[:70]}")
    return rows[:8]


def image_fingerprint(image: Image.Image) -> int:
    """64-bit difference hash; robust against re-encoding and resolution changes."""
    small = ImageOps.grayscale(image).resize((9, 8), Image.LANCZOS)
    pixels = list(small.getdata())
    bits = 0
    for row in range(8):
        for col in range(8):
            bits = (bits << 1) | (1 if pixels[row * 9 + col] > pixels[row * 9 + col + 1] else 0)
    return bits


def fingerprint_path(path: Path):
    try:
        with Image.open(path) as image:
            return image_fingerprint(image.convert("RGB"))
    except Exception:
        return None


def is_duplicate_fingerprint(fingerprint, existing: list, threshold: int = 6) -> bool:
    if fingerprint is None:
        return False
    return any(bin(fingerprint ^ old).count("1") <= threshold for old in existing)


def normalize_items(markup: str, from_index: int = 0) -> str:
    """Restore left/right alternation and <!-- N --> numbering from from_index on.

    Items before from_index are never touched, so an insertion only shifts the
    entries that come after it.
    """
    items = parse_chrono_items(markup)
    if not items or from_index >= len(items):
        return markup

    desired = [None] * len(items)
    for index in range(from_index):
        desired[index] = items[index]["is_alt"]
    prev_alt = items[from_index - 1]["is_alt"] if from_index > 0 else None
    for index in range(from_index, len(items)):
        alt = items[index]["is_alt"] if prev_alt is None else not prev_alt
        desired[index] = alt
        prev_alt = alt

    out = markup
    for index in range(len(items) - 1, from_index - 1, -1):
        item = items[index]
        start, end = item["start"], item["end"]
        block = out[start:end]
        class_match = re.match(r'<li class="([^"]*)"', block)
        if class_match:
            classes = class_match.group(1).split()
            has_alt = "is-alt" in classes
            if has_alt != desired[index]:
                if desired[index]:
                    classes.append("is-alt")
                else:
                    classes = [name for name in classes if name != "is-alt"]
                block = '<li class="' + " ".join(classes) + '"' + block[class_match.end():]
                out = out[:start] + block + out[end:]
            # keep the reveal animation coming from the side the entry sits on
            side = "right" if desired[index] else "left"
            block = out[start:end]
            block = re.sub(r'data-reveal="(left|right)"', f'data-reveal="{side}"', block, count=1)
            out = out[:start] + block + out[end:]

        prefix = out[:start]
        comment_match = re.search(r"<!--\s*\d+\s*-->\s*$", prefix)
        if comment_match:
            out = (
                prefix[: comment_match.start()]
                + re.sub(r"\d+", str(index + 1), comment_match.group(0), count=1)
                + out[start:]
            )
    return out


def insert_entry(markup: str, spec: dict, folder_rel: str, bases: list, videos: list):
    items = parse_chrono_items(markup)
    if not items:
        raise ValidationError("index.html에서 타임라인 항목을 찾지 못했습니다.")

    # Same date + same text already on the page: add the new media to it.
    existing, existing_block = find_matching_item(markup, spec)
    if existing is not None:
        anchors = "\n".join(build_media_anchor_lines(spec, folder_rel, bases, videos))
        span = find_gallery_span(existing_block)
        if span is not None:
            gallery_close = existing_block.rfind("</div>", span[0], span[1])
            line_start = existing_block.rfind("\n", 0, gallery_close) + 1
            merged = existing_block[:line_start] + anchors + "\n" + existing_block[line_start:]
        else:
            body_close = existing_block.rindex("</div>")
            line_start = existing_block.rfind("\n", 0, body_close) + 1
            gallery = (
                f'              <div class="chrono__gallery" role="group" aria-label="{gallery_label(spec, bases, videos)}">\n'
                + anchors
                + "\n              </div>\n"
            )
            merged = existing_block[:line_start] + gallery + existing_block[line_start:]

        photo_count = len(re.findall(r'class="chrono__photo(?! chrono__video)', merged))
        video_count = len(re.findall(r'class="chrono__photo chrono__video"', merged))
        label = []
        if photo_count:
            label.append(f"사진 {photo_count}장")
        if video_count:
            label.append(f"영상 {video_count}개")
        if label:
            merged = re.sub(
                r'(<div class="chrono__gallery"[^>]*aria-label=")[^"]*(")',
                lambda match: match.group(1)
                + esc(spec["caption"])
                + " "
                + "·".join(label)
                + match.group(2),
                merged,
                count=1,
            )
        return markup[: existing["start"]] + merged + markup[existing["end"]:]

    position = 0
    for index, item in enumerate(items):
        if item["key"] is not None and item["key"] <= spec["date_key"]:
            position = index + 1

    previous = items[position - 1] if position > 0 else None
    if previous is None:
        new_is_alt = True
    else:
        new_is_alt = not previous["is_alt"]

    number = position + 1
    block = build_item_block(spec, folder_rel, bases, videos, new_is_alt, number)

    if position == 0:
        insert_at = items[0]["start"]
        prefix = markup[:insert_at]
        comment_tail = re.search(r"[ \t]*<!--[^\n]*-->\s*$", prefix)
        if comment_tail:
            insert_at = comment_tail.start()
            new_markup = markup[:insert_at] + block + "\n\n" + markup[insert_at:]
        else:
            new_markup = markup[:insert_at] + block + "\n\n" + markup[insert_at:]
    else:
        insert_at = items[position - 1]["end"]
        new_markup = markup[:insert_at] + "\n\n" + block + markup[insert_at:]
    return normalize_items(new_markup, position)


def apply_entry(repo_root: Path, spec: dict, issue_number: int, download_fn) -> dict:
    index_path = repo_root / "index.html"
    if not index_path.exists():
        raise RuntimeError("index.html not found in repository root")
    markup = index_path.read_text(encoding="utf-8")

    existing, existing_block = find_matching_item(markup, spec)
    if spec.get("mode") == "attach" and existing is None:
        candidates = describe_candidates(markup, spec)
        detail = "\n\n비슷한 항목:\n" + "\n".join(candidates) if candidates else ""
        raise ValidationError(
            "기존 항목을 찾지 못했습니다. 날짜와 문구를 사이트의 항목과 똑같이 적어주세요."
            + detail
        )

    # Text-only entry: no media to process, just add the timeline line.
    if not spec["media_urls"]:
        if existing is not None:
            raise ValidationError(
                "같은 날짜·문구의 항목이 이미 있습니다. 다른 문구를 쓰거나 사진/영상을 함께 올려주세요."
            )
        new_markup = insert_entry(markup, spec, "", [], [])
        index_path.write_text(new_markup, encoding="utf-8", newline="\n")
        return {
            "folder": "",
            "photos": 0,
            "videos": 0,
            "duplicates": 0,
            "merged": False,
            "sizes": [],
            "issue": issue_number,
        }

    # Skip photos/videos that already exist in the target entry (perceptual hash).
    existing_fingerprints = []
    if existing_block:
        for rel in re.findall(r'(?:href|src|data-src|data-poster)="\./([^"]+)"', existing_block):
            target = repo_root / rel
            if target.is_file():
                fingerprint = fingerprint_path(target)
                if fingerprint is not None:
                    existing_fingerprints.append(fingerprint)

    sequence = 1
    while (repo_root / "album" / f"{spec['folder_date']}_{sequence:02d}").exists():
        sequence += 1
        if sequence > 99:
            raise ValidationError("같은 날짜의 앨범 폴더가 너무 많습니다.")

    folder_name = f"{spec['folder_date']}_{sequence:02d}"
    folder_rel = f"album/{folder_name}"
    folder_path = repo_root / folder_rel
    folder_path.mkdir(parents=True, exist_ok=False)

    bases = []
    sizes = []
    videos = []
    duplicates = 0
    try:
        for index, url in enumerate(spec["media_urls"], 1):
            try:
                raw = download_fn(url)
            except Exception as exc:
                raise ValidationError(f"{index}번째 파일을 내려받지 못했습니다: {exc}")
            kind = sniff_media(raw)
            if kind == "image":
                base = f"photo_{len(bases) + 1:02d}"
                try:
                    size = process_photo(raw, folder_path / base)
                except Exception as exc:
                    raise ValidationError(f"{index}번째 사진을 이미지로 읽지 못했습니다: {exc}")
                if is_duplicate_fingerprint(
                    fingerprint_path(folder_path / (base + "_thumb.jpg")), existing_fingerprints
                ):
                    for suffix in (".jpg", ".webp", "_thumb.jpg", "_thumb.webp"):
                        (folder_path / (base + suffix)).unlink(missing_ok=True)
                    duplicates += 1
                    continue
                bases.append(base)
                sizes.append(size)
            elif kind == "video":
                stem = folder_path / f"video_{len(videos) + 1:02d}"
                try:
                    info = process_video(raw, stem)
                except ValidationError:
                    raise
                except Exception as exc:
                    raise ValidationError(f"{index}번째 영상을 처리하지 못했습니다: {exc}")
                video_thumb = folder_path / (info["thumb"] + ".jpg") if info.get("thumb") else None
                if is_duplicate_fingerprint(
                    fingerprint_path(video_thumb) if video_thumb else None, existing_fingerprints
                ):
                    for name in (
                        info["src"],
                        info.get("poster"),
                        (info["thumb"] + ".jpg") if info.get("thumb") else None,
                        (info["thumb"] + ".webp") if info.get("thumb") else None,
                    ):
                        if name:
                            (folder_path / name).unlink(missing_ok=True)
                    duplicates += 1
                    continue
                videos.append(info)
            else:
                raise ValidationError(
                    f"{index}번째 파일이 사진/영상이 아닙니다. 사진 또는 짧은 mp4 영상을 올려주세요."
                )

        if not bases and not videos:
            if duplicates:
                raise ValidationError("이미 이 항목에 들어 있는 사진/영상입니다. 새 파일을 올려주세요.")
            raise ValidationError("추가할 사진/영상이 없습니다.")

        new_markup = insert_entry(markup, spec, folder_rel, bases, videos)
        index_path.write_text(new_markup, encoding="utf-8", newline="\n")
    except Exception:
        shutil.rmtree(folder_path, ignore_errors=True)
        raise

    return {
        "folder": folder_rel,
        "photos": len(bases),
        "videos": len(videos),
        "duplicates": duplicates,
        "merged": existing is not None,
        "sizes": sizes,
        "issue": issue_number,
    }


# --------------------------------------------------------------------------
# GitHub helpers
# --------------------------------------------------------------------------


def api_request(method: str, url: str, token: str, payload=None):
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
    elif method in ("POST", "PUT", "PATCH"):
        data = b""
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("Authorization", "Bearer " + token)
    request.add_header("Accept", "application/vnd.github+json")
    request.add_header("X-GitHub-Api-Version", "2022-11-28")
    request.add_header("User-Agent", "yuho-chrono-issue-bot")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(request, timeout=60) as response:
        raw = response.read().decode("utf-8")
        return json.loads(raw) if raw.strip() else {}


def comment_issue(api_base: str, number: int, token: str, body: str):
    api_request("POST", f"{api_base}/issues/{number}/comments", token, {"body": body})


def download_attachment(url: str, token: str) -> bytes:
    def fetch(with_auth: bool):
        request = urllib.request.Request(url)
        request.add_header("User-Agent", "yuho-chrono-issue-bot")
        if with_auth:
            request.add_header("Authorization", "Bearer " + token)
        with urllib.request.urlopen(request, timeout=90) as response:
            final_url = response.geturl()
            parsed = urllib.parse.urlparse(final_url)
            host = (parsed.hostname or "").lower()
            if not (
                host in (
                    "github.com",
                    "user-images.githubusercontent.com",
                    "private-user-images.githubusercontent.com",
                    "objects.githubusercontent.com",
                )
                or re.fullmatch(r"github-production-user-asset-[a-z0-9]+\.s3\.amazonaws\.com", host)
            ):
                raise ValueError(f"unexpected redirect host: {host}")
            data = response.read(MAX_DOWNLOAD_BYTES + 1)
            if len(data) > MAX_DOWNLOAD_BYTES:
                raise ValueError("image larger than 30 MB")
            return data

    try:
        return fetch(True)
    except Exception:
        return fetch(False)


def run_git(repo_root: Path, *args: str) -> str:
    completed = subprocess.run(
        ["git", *args],
        cwd=str(repo_root),
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    return completed.stdout.strip()


def commit_and_push(repo_root: Path, message: str) -> str:
    run_git(repo_root, "config", "user.name", "github-actions[bot]")
    run_git(repo_root, "config", "user.email", "41898282+github-actions[bot]@users.noreply.github.com")
    run_git(repo_root, "add", "--", "index.html", "album")
    status = run_git(repo_root, "status", "--porcelain")
    if not status:
        raise RuntimeError("no changes to commit")
    run_git(repo_root, "commit", "-m", message)
    run_git(repo_root, "push", "origin", "HEAD")
    return run_git(repo_root, "rev-parse", "--short", "HEAD")


def request_pages_build(api_base: str, token: str):
    try:
        api_request("POST", f"{api_base}/pages/builds", token)
    except Exception as exc:  # build already queued / not fatal
        print(f"pages build request skipped: {exc}")


def build_issue_body(issue_body: str, event_name: str, event_path: str) -> str:
    """Combine issue body with an owner's comment body for issue_comment events."""
    if event_name != "issue_comment" or not event_path:
        return issue_body
    path = Path(event_path)
    if not path.exists():
        return issue_body
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return issue_body
    comment_body = ((payload.get("comment") or {}).get("body") or "").strip()
    if not comment_body:
        return issue_body
    return issue_body + "\n\n" + comment_body


def main() -> int:
    repo = os.environ["GITHUB_REPOSITORY"]
    number = int(os.environ["ISSUE_NUMBER"])
    token = os.environ["GITHUB_TOKEN"]
    api_base = f"https://api.github.com/repos/{repo}"
    owner = repo.split("/")[0]

    try:
        issue = api_request("GET", f"{api_base}/issues/{number}", token)
    except Exception as exc:
        print(f"cannot read issue: {exc}", file=sys.stderr)
        return 1

    if issue.get("state") != "open":
        print(f"issue #{number} is {issue.get('state')}; skipping")
        return 0
    if (issue.get("user") or {}).get("login") != owner:
        print("issue author is not the repository owner; skipping")
        return 0

    # Photos may also be attached in a comment on the issue (handy on mobile).
    body = build_issue_body(
        issue.get("body") or "",
        os.environ.get("GITHUB_EVENT_NAME", ""),
        os.environ.get("GITHUB_EVENT_PATH", ""),
    )
    try:
        spec = parse_issue_body(body)
    except ValidationError as exc:
        comment_issue(
            api_base,
            number,
            token,
            f"⚠️ 사이트에 반영하지 못했습니다.\n\n- {exc}\n\n이슈 내용을 고치거나 사진 댓글을 달면 자동으로 다시 시도됩니다.",
        )
        print(f"validation error: {exc}", file=sys.stderr)
        return 1

    repo_root = Path(__file__).resolve().parents[2]
    try:
        result = apply_entry(repo_root, spec, number, lambda url: download_attachment(url, token))
    except ValidationError as exc:
        comment_issue(
            api_base,
            number,
            token,
            f"⚠️ 사이트에 반영하지 못했습니다.\n\n- {exc}\n\n이슈 내용을 고치거나 사진 댓글을 달면 자동으로 다시 시도됩니다.",
        )
        print(f"validation error: {exc}", file=sys.stderr)
        return 1
    except Exception as exc:
        comment_issue(
            api_base,
            number,
            token,
            f"⚠️ 처리 중 오류가 발생했습니다: `{str(exc).replace('`', '')[:300]}`\n\n이슈를 수정하면 다시 시도됩니다.",
        )
        traceback.print_exc()
        return 1

    short_text = spec["text"][:32] + ("…" if len(spec["text"]) > 32 else "")
    message = f"연대기 추가: {short_text} (이슈 #{number})"
    try:
        sha = commit_and_push(repo_root, message)
    except Exception as exc:
        comment_issue(
            api_base,
            number,
            token,
            f"⚠️ 변경은 만들었지만 커밋/푸시에 실패했습니다: `{str(exc).replace('`', '')[:300]}`",
        )
        traceback.print_exc()
        return 1

    request_pages_build(api_base, token)

    try:
        comment_issue(
            api_base,
            number,
            token,
            "\n".join(
                [
                    "✅ 연대기에 추가했습니다."
                    + (" (기존 항목에 병합)" if result.get("merged") else ""),
                    "",
                    f"- 날짜: `{spec['date_display']}`",
                    f"- 문구: {spec['text']}",
                    "- 사진/영상: "
                    + (
                        ", ".join(
                            part
                            for part in (
                                f"사진 {result['photos']}장" if result["photos"] else "",
                                f"영상 {result['videos']}개" if result.get("videos") else "",
                            )
                            if part
                        )
                        + f" → `{result['folder']}/`"
                        + (
                            f" (이미 있던 {result['duplicates']}개 제외)"
                            if result.get("duplicates")
                            else ""
                        )
                        if result["folder"]
                        else "없음 (텍스트만)"
                    ),
                    f"- 커밋: `{sha}` (main)",
                    f"- 사이트: {SITE_URL} (GitHub Pages 반영까지 보통 1~2분)",
                ]
            ),
        )
        api_request("PATCH", f"{api_base}/issues/{number}", token, {"state": "closed"})
    except Exception:
        traceback.print_exc()
        return 1

    print(
        "applied:",
        json.dumps(
            {
                "commit": sha,
                "folder": result["folder"],
                "photos": result["photos"],
                "date": spec["date_display"],
            },
            ensure_ascii=False,
        ),
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
