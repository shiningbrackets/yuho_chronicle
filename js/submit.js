(function () {
  "use strict";

  var root = document.documentElement;

  /* ---------- Theme (same behavior as the rest of the site) ---------- */

  var themeToggle = document.querySelector("[data-theme-toggle]");
  var storedTheme = null;

  try {
    storedTheme = localStorage.getItem("theme");
  } catch (error) {
    storedTheme = null;
  }

  if (storedTheme === "dark" || storedTheme === "light") {
    root.setAttribute("data-theme", storedTheme);
  }

  function effectiveTheme() {
    if (root.getAttribute("data-theme")) {
      return root.getAttribute("data-theme");
    }
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }

  function applyThemeIcon() {
    if (themeToggle) {
      themeToggle.classList.toggle("is-dark", effectiveTheme() === "dark");
    }
  }

  applyThemeIcon();

  if (themeToggle) {
    themeToggle.addEventListener("click", function () {
      var next = effectiveTheme() === "dark" ? "light" : "dark";
      root.setAttribute("data-theme", next);
      applyThemeIcon();
      try {
        localStorage.setItem("theme", next);
      } catch (error) {}
    });
  }

  /* ---------- Submission form ---------- */

  var form = document.getElementById("submitForm");
  if (!form) {
    return;
  }

  var OWNER = "shiningbrackets";
  var REPO = "yuho_chronicle";
  var BRANCH = "main";
  var API = "https://api.github.com/repos/" + OWNER + "/" + REPO;
  var TOKEN_KEY = "chrono-submit-token";
  var MAX_FILES = 20;
  var MAX_FILE_BYTES = 25 * 1024 * 1024;
  var DATE_RE = /^\d{2,4}\s*[.\/-]\s*\d{1,2}\s*[.\/-]\s*\d{1,2}(\s*(?:—|–|-|~)\s*\d{1,2})?$/;

  var dateInput = document.getElementById("f-date");
  var textInput = document.getElementById("f-text");
  var badgeInput = document.getElementById("f-badge");
  var captionInput = document.getElementById("f-caption");
  var modeSelect = document.getElementById("f-mode");
  var filesInput = document.getElementById("f-files");
  var tokenInput = document.getElementById("f-token");
  var submitButton = document.getElementById("submitButton");
  var statusEl = document.getElementById("submitStatus");

  var token = "";

  try {
    token = localStorage.getItem(TOKEN_KEY) || "";
  } catch (error) {
    token = "";
  }

  // Allow a one-time setup link like submit.html?t=<token>
  var params = new URLSearchParams(window.location.search);
  var urlToken = params.get("t");
  if (urlToken) {
    token = urlToken;
    try {
      localStorage.setItem(TOKEN_KEY, token);
    } catch (error) {}
    params.delete("t");
    var cleanQuery = params.toString();
    window.history.replaceState(
      null,
      "",
      window.location.pathname + (cleanQuery ? "?" + cleanQuery : "") + window.location.hash
    );
  }

  if (tokenInput) {
    tokenInput.value = token;
  }

  function setStatus(message, kind) {
    if (!statusEl) {
      return;
    }
    statusEl.textContent = message;
    statusEl.className = "submit__status" + (kind ? " is-" + kind : "");
  }

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  function makeId() {
    var now = new Date();
    return (
      String(now.getFullYear()) +
      pad(now.getMonth() + 1) +
      pad(now.getDate()) +
      "-" +
      pad(now.getHours()) +
      pad(now.getMinutes()) +
      pad(now.getSeconds())
    );
  }

  function safeName(name, index) {
    var dot = name.lastIndexOf(".");
    var base = dot > 0 ? name.slice(0, dot) : name;
    var ext = dot > 0 ? name.slice(dot + 1) : "";
    base = base
      .normalize("NFKD")
      .replace(/[^\w.-]+/g, "_")
      .replace(/_+/g, "_")
      .slice(0, 40);
    ext = ext.toLowerCase().replace(/[^a-z0-9]+/g, "");
    return pad(index + 1) + "_" + (base || "file") + (ext ? "." + ext : "");
  }

  function toBase64(arrayBuffer) {
    var bytes = new Uint8Array(arrayBuffer);
    var chunk = 0x8000;
    var parts = [];
    for (var i = 0; i < bytes.length; i += chunk) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
    }
    return btoa(parts.join(""));
  }

  function explain(status, detail) {
    if (status === 401) {
      return "비밀번호가 올바르지 않습니다.";
    }
    if (status === 403) {
      return "비밀번호 권한이 부족합니다 (저장소 쓰기 권한 필요).";
    }
    if (status === 404) {
      return "저장소를 찾을 수 없습니다. 비밀번호 권한을 확인해주세요.";
    }
    if (status === 422) {
      return "이미 같은 파일이 있습니다. 잠시 후 다시 시도해주세요.";
    }
    if (status === 413) {
      return "파일이 너무 큽니다.";
    }
    return (detail || "요청에 실패했습니다.") + " (" + status + ")";
  }

  async function putContent(path, contentBase64, message, authToken) {
    var encodedPath = path
      .split("/")
      .map(function (part) {
        return encodeURIComponent(part);
      })
      .join("/");
    var response = await fetch(API + "/contents/" + encodedPath, {
      method: "PUT",
      headers: {
        Authorization: "Bearer " + authToken,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: message, content: contentBase64, branch: BRANCH }),
    });
    if (!response.ok) {
      var detail = "";
      try {
        detail = (await response.json()).message || "";
      } catch (error) {}
      throw new Error(explain(response.status, detail));
    }
  }

  function buildMeta(id, fileNames) {
    var mode =
      modeSelect && modeSelect.value === "attach"
        ? "기존 항목에 추가 (중복 방지)"
        : "새 항목으로 추가 (기본)";
    var media = fileNames
      .map(function (name) {
        return "![image](inbox/" + id + "/" + name + ")";
      })
      .join("\n\n");
    return (
      "### 추가 방식\n\n" +
      mode +
      "\n\n### 날짜\n\n" +
      dateInput.value.trim() +
      "\n\n### 배지 (선택)\n\n" +
      (badgeInput.value.trim() || "_No response_") +
      "\n\n### 캡션 (선택)\n\n" +
      (captionInput.value.trim() || "_No response_") +
      "\n\n### 문구\n\n" +
      textInput.value.trim() +
      "\n\n### 사진 / 짧은 영상 (선택)\n\n" +
      media +
      "\n"
    );
  }

  async function handleSubmit(event) {
    event.preventDefault();

    var dateValue = dateInput.value.trim();
    var textValue = textInput.value.trim();
    var files = filesInput.files ? Array.prototype.slice.call(filesInput.files) : [];
    var authToken = tokenInput.value.trim() || token;

    if (!DATE_RE.test(dateValue)) {
      setStatus("날짜를 확인해주세요. 예: 26.12.25 또는 26.12.06 - 07", "error");
      dateInput.focus();
      return;
    }
    if (!textValue) {
      setStatus("문구를 적어주세요.", "error");
      textInput.focus();
      return;
    }
    if (!files.length) {
      setStatus("사진이나 영상을 선택해주세요.", "error");
      return;
    }
    if (files.length > MAX_FILES) {
      setStatus("파일은 최대 " + MAX_FILES + "개까지 보낼 수 있습니다.", "error");
      return;
    }
    for (var i = 0; i < files.length; i++) {
      if (files[i].size > MAX_FILE_BYTES) {
        setStatus("'" + files[i].name + "' 파일이 25MB를 넘습니다.", "error");
        return;
      }
    }
    if (!authToken) {
      setStatus("비밀번호를 입력해주세요.", "error");
      tokenInput.focus();
      return;
    }

    token = authToken;
    try {
      localStorage.setItem(TOKEN_KEY, token);
    } catch (error) {}

    submitButton.disabled = true;
    var id = makeId();
    var names = files.map(function (file, index) {
      return safeName(file.name, index);
    });

    try {
      for (var index = 0; index < files.length; index++) {
        setStatus("보내는 중… (" + (index + 1) + " / " + (files.length + 1) + ")");
        var buffer = await files[index].arrayBuffer();
        await putContent(
          "inbox/" + id + "/" + names[index],
          toBase64(buffer),
          "inbox: " + id + " (" + (index + 1) + "/" + files.length + ")",
          token
        );
      }
      setStatus("보내는 중… (" + (files.length + 1) + " / " + (files.length + 1) + ")");
      await putContent(
        "inbox/" + id + "/meta.md",
        toBase64(new TextEncoder().encode(buildMeta(id, names)).buffer),
        "inbox: " + id + " (meta)",
        token
      );
      setStatus("보냈습니다! 보통 1~2분 안에 유호의 연대기에 올라갑니다.", "success");
      form.reset();
      tokenInput.value = token;
    } catch (error) {
      setStatus(error.message || "전송에 실패했습니다.", "error");
    } finally {
      submitButton.disabled = false;
    }
  }

  form.addEventListener("submit", handleSubmit);
})();
