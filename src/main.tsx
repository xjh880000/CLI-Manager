import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { isTauri } from "./lib/api";
import { initLogging } from "./lib/logger";
import "./web/mobile.css"; // 移动端/窄屏响应式适配（桌面与 Web 共用）

// 双模式入口：桌面（Tauri）与 Web（浏览器 17999）共用同一套完整 App。
// 传输层差异由 lib/api.ts（invoke / REST）、lib/db.ts（SQLite / SQL 代理）、
// web/storeCompat.ts（plugin-store / localStorage）在运行时自动分流，UI 完全一致。
const inTauri = isTauri();
if (inTauri) {
  void initLogging();
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
