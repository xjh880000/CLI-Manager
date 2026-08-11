import { useMemo } from "react";
import type { LanguageFn } from "highlight.js";
import hljs from "highlight.js/lib/core";
import typescript from "highlight.js/lib/languages/typescript";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import markdown from "highlight.js/lib/languages/markdown";
import yaml from "highlight.js/lib/languages/yaml";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import go from "highlight.js/lib/languages/go";
import php from "highlight.js/lib/languages/php";
import ruby from "highlight.js/lib/languages/ruby";
import powershell from "highlight.js/lib/languages/powershell";
import shell from "highlight.js/lib/languages/shell";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import diff from "highlight.js/lib/languages/diff";
import plaintext from "highlight.js/lib/languages/plaintext";
import "./SyntaxHighlight.css";

/** 需要注册的高亮语言（覆盖开发中常用格式：ts/json/py/rs/md 等） */
const LANGUAGES: Array<[string, LanguageFn]> = [
  ["typescript", typescript],
  ["javascript", javascript],
  ["json", json],
  ["python", python],
  ["bash", bash],
  ["xml", xml],
  ["css", css],
  ["rust", rust],
  ["sql", sql],
  ["markdown", markdown],
  ["yaml", yaml],
  ["ini", ini],
  ["java", java],
  ["cpp", cpp],
  ["csharp", csharp],
  ["go", go],
  ["php", php],
  ["ruby", ruby],
  ["powershell", powershell],
  ["shell", shell],
  ["dockerfile", dockerfile],
  ["diff", diff],
  ["plaintext", plaintext],
];

let languagesRegistered = false;
function ensureRegistered() {
  if (languagesRegistered) return;
  for (const [name, fn] of LANGUAGES) {
    hljs.registerLanguage(name, fn as never);
  }
  languagesRegistered = true;
}

/** 扩展名 → highlight.js 语言名 映射 */
const EXT_LANG: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  json: "json", jsonc: "json", json5: "json", lock: "json",
  py: "python", pyi: "python", pyw: "python",
  sh: "bash", bash: "bash", zsh: "bash",
  ps1: "powershell", psd1: "powershell", psm1: "powershell", bat: "powershell", cmd: "powershell",
  html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml", svelte: "xml",
  css: "css", scss: "css", less: "css", sass: "css",
  rs: "rust",
  sql: "sql",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  yml: "yaml", yaml: "yaml",
  toml: "ini",
  ini: "ini", conf: "ini", cfg: "ini", env: "ini", properties: "ini", editorconfig: "ini",
  java: "java",
  c: "cpp", h: "cpp", cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp",
  cs: "csharp",
  go: "go",
  php: "php",
  rb: "ruby", rake: "ruby", gemspec: "ruby",
  diff: "diff", patch: "diff",
  txt: "plaintext", log: "plaintext", text: "plaintext",
};

/** 根据文件名/扩展名推断高亮语言 */
export function detectLanguage(filePath: string): string {
  if (!filePath) return "plaintext";
  const name = filePath.split(/[/\\]/).pop() ?? "";
  const lower = name.toLowerCase();
  if (lower === "dockerfile" || lower.startsWith("dockerfile.")) return "dockerfile";
  if (lower === "makefile" || lower === "gnumakefile") return "ini";
  if (lower === ".gitignore" || lower === ".gitattributes" || lower === ".env") return "ini";
  const ext = name.includes(".") ? lower.split(".").pop()! : lower;
  return EXT_LANG[ext] ?? "plaintext";
}

interface SyntaxHighlightProps {
  code: string;
  /** 传入文件路径时按扩展名自动检测语言 */
  filePath?: string | null;
  /** 显式指定 highlight.js 语言名，优先于 filePath 检测 */
  language?: string;
  className?: string;
}

/**
 * 代码语法高亮预览（基于 highlight.js，配色跟随应用深浅主题）。
 * 用于在文件预览区渲染 ts / json / py / rs 等源码，达到接近编辑器的高可读性。
 */
export function SyntaxHighlight({ code, filePath, language, className }: SyntaxHighlightProps) {
  ensureRegistered();
  const html = useMemo(() => {
    const lang = language ?? (filePath ? detectLanguage(filePath) : "plaintext");
    try {
      if (hljs.getLanguage(lang)) {
        return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
      }
    } catch {
      // 高亮失败时回退
    }
    try {
      return hljs.highlightAuto(code).value;
    } catch {
      return code;
    }
  }, [code, filePath, language]);

  return (
    <div className={`sh-code ${className ?? ""}`}>
      <pre>
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  );
}

export default SyntaxHighlight;
