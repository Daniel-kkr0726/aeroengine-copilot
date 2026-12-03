/* 固定巡航工况的外涵喷口教学实验，来自 pyCycle 高涵道比涡扇示例 OD_full_pwr。 */
(function () {
  'use strict';

  // 35,000 ft，Ma 0.80，T4 = 2857 °R。列为面积百分比、净推力 kN、整机入口流量 kg/s。
  const samples = [
    [98, 26.32871937091774, 154.8383103348772],
    [99, 26.280828919395884, 155.49904808937302],
    [100, 26.244507556997583, 156.17327571829227],
    [101, 26.02285830811849, 156.40832561646735],
    [102, 25.813249510229824, 156.6678825882001]
  ];

  function evaluate(areaPercent) {
    if (!Number.isFinite(areaPercent) || areaPercent < samples[0][0] || areaPercent > samples.at(-1)[0]) {
      return null;
    }
    const upperIndex = samples.findIndex((sample, index) => index > 0 && sample[0] >= areaPercent);
    const [a, f1, m1] = samples[upperIndex - 1];
    const [b, f2, m2] = samples[upperIndex];
    const weight = (areaPercent - a) / (b - a);
    return {
      netThrustKN: f1 + (f2 - f1) * weight,
      inletFlowKgPerSec: m1 + (m2 - m1) * weight
    };
  }

  const condition = Object.freeze({ altitudeFt: 35000, altitudeM: 10668, mach: 0.8, t4K: 1587 });
  const reference = { condition, evaluate };
  if (typeof module === 'object' && module.exports) module.exports = reference;
  else window.AERO_NOZZLE_REFERENCE = reference;
})();
