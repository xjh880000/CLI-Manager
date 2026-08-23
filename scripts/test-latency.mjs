// 端到端打字延迟实测：创建 PTY → WS 发送字符 → 测量回显到达时间
// 用法：node test-latency.mjs [次数]
const BASE = "http://127.0.0.1:17999";
const PASSWORD = "weilai14";
const N = parseInt(process.argv[2] || "10", 10);

const cookieHeader = { Cookie: `cli_manager_password=${PASSWORD}` };

async function main() {
  // 1. 创建 PTY
  const res = await fetch(`${BASE}/api/terminal/create`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...cookieHeader },
    body: JSON.stringify({ cwd: process.cwd(), env_vars: null, shell: null, panel: false }),
  });
  if (!res.ok) {
    console.error("create failed:", res.status, await res.text());
    process.exit(1);
  }
  const { session_id } = await res.json();
  console.log("PTY created:", session_id);

  // 2. WS 连接
  const ws = new WebSocket(`ws://127.0.0.1:17999/ws/pty/${session_id}?password=${PASSWORD}`);
  let pendingChar = null;
  let sentAt = 0;
  const results = [];
  let gotInitialOutput = false;

  await new Promise((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = (e) => reject(new Error("ws error"));
    setTimeout(() => reject(new Error("ws connect timeout")), 5000);
  });
  console.log("WS connected");

  // 3. 收输出：匹配 pending 字符则记录回显延迟
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data));
      if (msg.type === "output") {
        if (!gotInitialOutput) {
          gotInitialOutput = true; // shell banner，忽略
          return;
        }
        if (pendingChar !== null) {
          const dt = Date.now() - sentAt;
          results.push({ char: pendingChar, ms: dt });
          pendingChar = null;
        }
      }
    } catch {}
  };

  // 等 shell 启动稳定
  await sleep(2500);

  // 4. 逐字符发送并计时（英文 + 中文）
  const chars = [];
  for (let i = 0; i < Math.ceil(N / 2); i++) chars.push("x");
  for (let i = 0; i < Math.floor(N / 2); i++) chars.push("你");

  for (const ch of chars) {
    pendingChar = ch;
    sentAt = Date.now();
    ws.send(JSON.stringify({ type: "write", data: ch }));
    // 等回显，最多 3s
    const start = Date.now();
    while (pendingChar !== null && Date.now() - start < 3000) {
      await sleep(5);
    }
    if (pendingChar !== null) {
      results.push({ char: ch, ms: -1 }); // 超时未回显
      pendingChar = null;
    }
    await sleep(150);
  }

  // 5. 统计
  const ok = results.filter((r) => r.ms >= 0);
  const timeout = results.filter((r) => r.ms < 0);
  console.log("\n===== 本地 PTY 回显延迟 =====");
  for (const r of results) console.log(`  '${r.char}' : ${r.ms >= 0 ? r.ms + "ms" : "TIMEOUT(>3s)"}`);
  if (ok.length) {
    const times = ok.map((r) => r.ms);
    console.log(`\n成功 ${ok.length}/${results.length}，min=${Math.min(...times)}ms avg=${Math.round(times.reduce((a,b)=>a+b,0)/times.length)}ms max=${Math.max(...times)}ms`);
  }
  if (timeout.length) console.log(`超时未回显: ${timeout.length}`);

  // 6. 清理
  await fetch(`${BASE}/api/terminal/close`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...cookieHeader },
    body: JSON.stringify({ session_id }),
  });
  ws.close();
  process.exit(0);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

main().catch((e) => {
  console.error("ERROR:", e.message);
  process.exit(1);
});
