#!/usr/bin/env python3
"""Process inbox/ submissions uploaded by submit.html.

Each inbox/<id>/ folder contains media files and a meta.md written in the same
section format as the GitHub issue form, with media referenced as
`![image](inbox/<id>/<file>)`. Successful folders are removed (the entry is
added to index.html); failed ones move to inbox-failed/<id>/ with ERROR.txt.
"""

import shutil
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from chrono_photo_issue import ValidationError, apply_entry, parse_issue_body  # noqa: E402


def main() -> int:
    repo_root = Path(__file__).resolve().parents[2]
    inbox = repo_root / "inbox"
    failed_root = repo_root / "inbox-failed"

    if not inbox.is_dir():
        print("no inbox folder")
        return 0

    folders = sorted(path.parent for path in inbox.glob("*/meta.md"))
    if not folders:
        print("no submissions")
        return 0

    processed = 0
    failures = 0

    for folder in folders:
        body = (folder / "meta.md").read_text(encoding="utf-8")
        try:
            spec = parse_issue_body(body, allow_local_inbox=True)

            def download_fn(url, base=repo_root):
                if not url.startswith("inbox/"):
                    raise ValueError(f"unexpected media path: {url}")
                path = base / url
                if not path.is_file():
                    raise FileNotFoundError(url)
                return path.read_bytes()

            result = apply_entry(repo_root, spec, 0, download_fn)
        except ValidationError as exc:
            failures += 1
            failed_root.mkdir(exist_ok=True)
            target = failed_root / folder.name
            if target.exists():
                shutil.rmtree(target)
            shutil.move(str(folder), str(target))
            (target / "ERROR.txt").write_text(str(exc) + "\n", encoding="utf-8")
            print(f"[failed] {folder.name}: {exc}")
        except Exception:
            failures += 1
            traceback.print_exc()
        else:
            shutil.rmtree(folder)
            processed += 1
            print(
                f"[ok] {folder.name}: {result['folder']} "
                f"photos={result['photos']} videos={result['videos']} "
                f"merged={result['merged']} duplicates={result['duplicates']}"
            )

    print(f"processed={processed} failures={failures}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
