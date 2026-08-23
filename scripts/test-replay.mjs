// 回放缓冲验证：创建 PTY → 首次 WS 收到提示符 → 断开 → 重连 → 应立刻收到历史回放
const BASE = "http://127.0.0.1:17999";
const PASSWORD = "weilai14";
const cookieHeader = { Cookie: `cli_manager_password=${PASSWORD}` };

function connect(sessionId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:17999/ws/pty/${sessionId}?password=${PASSWORD}`);
    const chunks = [];
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === "output") {
          const text = Buffer.from(msg.data, "base64").toString("utf8");
          chunks.push(text);
        }
      } catch {}
    };
    ws.onopen = () => resolve({ ws, chunks });
    ws.onerror = () => reject(new Error("ws error"));
    setTimeout(() => reject(new Error("connect timeout")), 8000);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // 1. 创建 PTY
  const res = await fetch(`${BASE}/api/terminal/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...cookieHeader },
    body: JSON.stringify({ cwd: process.cwd(), env_vars: null, shell: null, panel: false }),
  });
  const { session_id } = await res.json();
  console.log("PTY created:", session_id);

  // 2. 第一次连接，等 PowerShell 提示符出现
  const c1 = await connect(session_id);
  let promptSeen = false;
  for (let i = 0; i < 60; i++) {
    await sleep(200);
    if (c1.chunks.join("").includes("PS ")) { promptSeen = true; break; }
  }
  console.log("首次连接看到提示符:", promptSeen);
  c1.ws.close();
  await sleep(500);

  // 3. 第二次连接（模拟刷新页面）：应立即收到历史回放（含提示符）
  const c2 = await connect(session_id);
  await sleep(1500); // 给回放消息到达时间
  const replayed = c2.chunks.join("");
  const hasPrompt = replayed.includes("PS ");
  const bytes = Buffer.byteLength(replayed);
  console.log("重连后回放字节数:", bytes);
  console.log("重连后回放包含提示符:", hasPrompt);
  if (hasPrompt) {
    const idx = replayed.lastIndexOf("PS ");
    console.log("回放末尾片段:", JSON.stringify(replayed.slice(Math.max(0, idx - 20), idx + 40)));
  }
  c2.ws.close();

  // 4. 清理
  await fetch(`${BASE}/api/terminal/close`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...cookieHeader },
    body: JSON.stringify({ session_id }),
  });
  console.log(hasPrompt && bytes > 0 ? "\n✅ 回放功能正常" : "\n❌ 回放异常");
  process.exit(hasPrompt ? 0 : 1);
}

main().catch((e) => { console.error("ERROR:", e.message); process.exit(1); });
