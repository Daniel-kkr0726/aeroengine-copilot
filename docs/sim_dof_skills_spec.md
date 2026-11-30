# 航发智擎 · 10 维可调自由量与 LLM Skills 接口规范（Role C → D / 队长）

> **用途**：回应导师与队长关于“LLM 作为 Controller 灵活调用 Skills 响应观众提问（如‘马力大一点’‘稍微热一点’），仿真侧到底能提供多少可即时计算的自由量”的核心问题。
> **实现位置**：[demo/assets/sim.js](file:///home/feng/work/repos/aeroengine-copilot/demo/assets/sim.js)（挂载 `window.AERO_SIM`）
> **离线可视化联调页**：直接双击打开 [demo/sim_lab.html](file:///home/feng/work/repos/aeroengine-copilot/demo/sim_lab.html) 即可亲手测试全部 10 个自由量与差分结果。

---

## 1. 可即时计算的 10 个自由量清单（`AERO_SIM.DOF_CATALOG`）

所有自由量单次求解均在 **微秒级（~2–5 µs）** 完成，全部内置越界限幅与 NaN 防护（绝不静默外推）：

| # | 参数名 (`key`) | 物理含义 | 分类 | 教学包线 | 默认值 | 计算内核 | 观众典型问法 |
|---|---|---|---|---|---|---|---|
| 1 | `n1` | 油门 / 低压转子转速 (%) | 运行工况 | `20 – 100` | `85` | 多项式代理 / 0D | “马力大一点”“推满油门”“收油门到慢车” |
| 2 | `h` (`alt`) | 飞行高度 (m) | 运行工况 | `0 – 11000` | `0` | 多项式代理 / 0D | “飞高一点”“爬升到一万米巡航” |
| 3 | `ma` (`mach`) | 飞行马赫数 | 运行工况 | `0 – 0.85` | `0.25` | 多项式代理 / 0D | “飞快一点”“0.78 马赫巡航” |
| 4 | `t4` | 涡轮前最高温度设定 (K) | 运行工况 | `1600 – 1950` | `1880` | 多项式代理 / 0D | “燃烧室烧热一点”“提高热负荷” |
| 5 | `deltaISA` | 环境大气温差 ΔISA (°C) | 环境条件 | `-20 – +30` | `0` | 自动切 0D 循环 | “夏天大热天起飞会怎样？”“极寒天气？” |
| 6 | `bprScale` | 涵道比构型倍率 (×) | 设计构型 | `0.6 – 1.5` | `1.0` | 自动切 0D 循环 | “把风扇做大一点/大涵道比省油吗？” |
| 7 | `etaFan` | 风扇气动效率倍率 (×) | 部件健康 | `0.75 – 1.05` | `1.0` | 自动切 0D 循环 | “风扇叶片轻微磨损/结冰会怎样？” |
| 8 | `etaComp` | 压气机气动效率倍率 (×) | 部件健康 | `0.75 – 1.05` | `1.0` | 自动切 0D 循环 | “压气机积灰老化会怎样？” |
| 9 | `etaTurb` | 涡轮气动效率倍率 (×) | 部件健康 | `0.75 – 1.05` | `1.0` | 自动切 0D 循环 | “涡轮热端轻微烧蚀/冷却变差？” |
| 10 | `severity` | 鸟击故障严重度 (0–1) | 故障注入 | `0 – 1` | `0` | 代理 / 0D + 折算 | “轻微撞鸟 vs 严重鸟击有什么区别？” |

> **自动切换机制**：当观众只调整前 4 个基础工况时，默认走离线 5 阶多项式代理；一旦观众问到环境/构型/部件老化（第 5–9 项），`sim.js` 自动无缝切换至 0D 循环精确计算，并附带中文 `warnings` 说明，前端与 LLM 均无感。

---

## 2. 给 D 同学（LLM Skills）直接调用的 3 个核心 API

### API 1：`AERO_SIM.adjustAndSimulate(currentState, deltas)` —— 接住“模糊/相对提问”
观众经常不会报精确数字，而是说“马力大一点”“再热一点”。LLM 只需输出相对增量 `deltas`，该函数一次算完 **`before`、`after` 与 `diff`**，LLM 直接照着 `diff` 讲人话，**杜绝大模型自己做减法算错数**：

```js
// 例：观众问“这时候马力大一点会怎么样？”
const res = window.AERO_SIM.adjustAndSimulate(currentState, { deltaN1: 6 });
// res.diff => { F: +12.3, F_pct: +16.2, egt: +18.5, sfc: +1.1, smHpc: -1.4, smFan: -0.9 }
// res.after.alerts => 是否触发 EGT 红线 / 喘振黄线告警
```

### API 2：`AERO_SIM.analyzeSensitivity(currentState, param, step)` —— 接住“还能再加吗 / 安全吗”
```js
// 例：观众问“现在还能继续加大油门吗？离超温还差多少？”
const sens = window.AERO_SIM.analyzeSensitivity(currentState, 'n1', 5);
// sens.safetyMargins => { egtToRedlineC: 279.8, smHpcToWarn: 5.0, smFanToWarn: 9.3 }
// sens.responseDelta => { F: +10.2, egt: +15.1, ... }
```

### API 3：`AERO_SIM.runSimulation(params)` —— 绝对工况精确求解
用于慢车/巡航/起飞一键切换或观众给出明确数字（如“高度 10000 米、0.78 马赫”）。

---

## 3. 推荐给 LLM 的 Skill JSON Schema（D 可直接复制进 `tools.js`）

```json
{
  "name": "adjust_engine_and_simulate",
  "description": "基于当前发动机状态，按观众的自然语言意图对 10 个自由量做相对增量或绝对调整，并返回调整前后的性能变化量(diff)与安全告警。",
  "parameters": {
    "type": "object",
    "properties": {
      "deltaN1": { "type": "number", "description": "油门/转速相对增量(%)，如'马力大一点'填 +5~+8，'小一点'填 -5" },
      "deltaH": { "type": "number", "description": "高度相对增量(m)，如'飞高一点'填 +2000" },
      "deltaMa": { "type": "number", "description": "马赫数相对增量，如'飞快一点'填 +0.1" },
      "deltaT4": { "type": "number", "description": "涡轮前温度相对增量(K)，如'稍微热一点'填 +30~+50" },
      "deltaISA": { "type": "number", "description": "环境大气温差(°C, -20~+30)，如'夏天高温'填 +20" },
      "bprScale": { "type": "number", "description": "涵道比倍率(0.6~1.5)，如'大涵道比省油构型'填 1.3" },
      "etaFan": { "type": "number", "description": "风扇效率倍率(0.75~1.05)，如'风扇磨损/结冰'填 0.88" },
      "etaComp": { "type": "number", "description": "压气机效率倍率(0.75~1.05)，如'压气机积灰'填 0.88" },
      "etaTurb": { "type": "number", "description": "涡轮效率倍率(0.75~1.05)，如'热端烧蚀'填 0.88" },
      "severity": { "type": "number", "description": "鸟击故障严重度(0~1)，0为健康，0.5为中度，1.0为严重" }
    }
  }
}
```
