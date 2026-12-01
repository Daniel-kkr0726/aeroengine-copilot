/* 航发智擎 · 分步讲解分镜数据
 * 负责人：D（知识库 / LLM），B（前端）只消费这份数据，不在这里改。
 * 约定：每个 step 对应 3D 里的一个部件，前端按 part + camera 驱动画面，
 *      按 lines 逐字打字幕，按 duration 自动走下一步。
 * 内容口径：教学演示量级，依据 NASA Glenn《Beginner's Guide to Aeronautics》
 *          与 CCAR-33 公开条款，每句都能在公开资料里找到对应说明。
 */
window.TEACHING_SCRIPT = [
  {
    id: 'fan',
    name: '风扇',
    part: 'fan',
    camera: 'fan',
    cut: 0.34,
    duration: 20000,
    title: '第一站 · 风扇',
    lines: [
      '最前面这排宽叶片就是风扇，它把外面的空气吸进来。',
      '吸进来的空气大部分从外圈绕开核心机直接向后流，这部分和核心流量的比值就是涵道比，也是涡扇比涡喷省油的关键。'
    ]
  },
  {
    id: 'lpc',
    name: '低压压气机',
    part: 'lpc',
    camera: 'lpc',
    cut: 0.34,
    duration: 18000,
    title: '第二站 · 压气机',
    lines: [
      '风扇后面的压气机把空气一级一级挤紧，压力和温度同时升高。',
      '压得越紧，同样多的空气就能在燃烧室里放出越多能量——但压得太狠，气流会憋不住，这就是喘振，所以要看喘振裕度。'
    ]
  },
  {
    id: 'combustor',
    name: '燃烧室',
    part: 'combustor',
    camera: 'combustor',
    cut: 0.34,
    duration: 18000,
    title: '第三站 · 燃烧室',
    lines: [
      '燃烧室里喷油、点火，把化学能变成高温高压燃气。',
      '燃气离开燃烧室的温度就是 T4，这里是整台发动机最热的地方，EGT 那条红线就是在盯着它。'
    ]
  },
  {
    id: 'hpt',
    name: '高压涡轮',
    part: 'hpt',
    camera: 'hpt',
    cut: 0.34,
    duration: 18000,
    title: '第四站 · 涡轮',
    lines: [
      '高温燃气先冲过高压涡轮，被取走一部分能量，再通过高压轴去带动前面的高压压气机。',
      '涡轮自己不烧油，它靠燃气推动——叶片长期工作在 T4 附近，是热端最敏感、也最容易损坏的部件。'
    ]
  },
  {
    id: 'nozzle',
    name: '尾喷管',
    part: 'nozzle',
    camera: 'nozzle',
    cut: 0.34,
    duration: 18000,
    title: '第五站 · 尾喷管',
    lines: [
      '最后剩下的压力能在尾喷管里变成高速射流，反作用力就是推力。',
      '右下角的推力读数、下面这条推力曲线，和刚才这五步用的是同一个模型——不是预先录好的数字。'
    ]
  }
];