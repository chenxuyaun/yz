/**
 * 无界面自检：确定性、校验闸门、Markdown 导出。
 * 跑法：node apps/horror/test/selftest.mjs
 * 不需要模型、不需要网络——这些逻辑本身就该能被独立验证。
 */
import { rollParams } from '../server/catalog.mjs';
import { validateInstance, extractJson, toMarkdown, findMirroredRules } from '../server/prompt.mjs';

let pass = 0;
let fail = 0;

function check(name, ok, detail = '') {
  if (ok) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

console.log('== 确定性 ==');
{
  const a = rollParams({ seed: 'SEED-A' });
  const b = rollParams({ seed: 'SEED-A' });
  check('同种子同结果', JSON.stringify(a) === JSON.stringify(b));

  const c = rollParams({ seed: 'SEED-B' });
  check('异种子不同结果', JSON.stringify(a) !== JSON.stringify(c));

  // 锁一项不能扰动其他项：用户会以为复现坏了
  const locked = rollParams({ seed: 'SEED-A', themeId: 'hospital' });
  check('锁题材不影响内核', locked.core.id === a.core.id, `${locked.core.id} vs ${a.core.id}`);
  check('锁题材不影响难度', locked.difficulty.id === a.difficulty.id);
  check('锁题材生效', locked.theme.id === 'hospital');

  const allLocked = rollParams({ seed: 'SEED-A', themeId: 'village', coreId: 'loop', difficultyId: 'A' });
  check('三项全锁', allLocked.theme.id === 'village' && allLocked.core.id === 'loop' && allLocked.difficulty.id === 'A');

  const unknown = rollParams({ seed: 'SEED-A', themeId: 'not-a-theme' });
  check('未知 id 回退到随机', unknown.theme.id === a.theme.id);

  const emptySeed = rollParams({ seed: '' });
  check('空种子也能出结果', Boolean(emptySeed.theme && emptySeed.core && emptySeed.difficulty));
}

console.log('== JSON 解析 ==');
{
  check('剥 ```json 围栏', extractJson('```json\n{"a":1}\n```')?.a === 1);
  check('剥无语言围栏', extractJson('```\n{"a":2}\n```')?.a === 2);
  check('前后有废话时截取', extractJson('好的，这是副本：\n{"b":3}\n希望你喜欢')?.b === 3);
  check('非 JSON 返回 null', extractJson('完全不包含结构') === null);
  check('非字符串返回 null', extractJson(null) === null);
}

console.log('== 校验闸门 ==');

const params = rollParams({ seed: 'CHECK' });

const good = {
  title: '末班车不来',
  premise: '你在这条线上跑了三年夜班，闭着眼也能报出每一站。可今晚的车厢比平时长，' +
    '车窗外没有隧道壁，只有一片匀速后退的黑。广播说下一站是终点，而你从没听说过这个站名，' +
    '座位底下有人用指甲刻了一行字：「别在终点下车」。',
  objective: { main: '在车停稳之前找到真正的出口', hidden: '弄清刻字的人是谁' },
  rules: {
    explicit: ['必须全程停留在最后一节车厢。', '禁止与穿深色制服的乘务员对视超过三秒。', '若听到广播报出你的本名，立刻低头数到十。', '禁止使用手机照明。', '必须在每次停站时重新确认同行人数。'],
    implicit: ['不要回应任何搭话（从第一站出现的空座位可推出）。', '人数永远比你以为的多一个（从上一条的重新确认可推出）。', '刻字的笔迹会变（从座位下出现的第二行字可推出）。'],
    mutable: '当车厢人数少于四人时，明示规则第三条改为「听到本名必须立刻回答」，并持续到下一次停站。',
  },
  entities: [
    { name: '乘务员', form: '深色制服，帽檐下没有五官，只在停站时出现', behavior: '逐个查票，查到你时会停住等你抬头', tell: '它的影子比身体慢半拍' },
    { name: '刻字人', form: '不存在实体，只以字迹出现', behavior: '每停一站就多刻一行，内容互相矛盾', tell: '最新的一行永远比上一行更用力' },
    { name: '多出来的那个', form: '和你同行者中多出的一人，长相普通', behavior: '从不主动说话，但你回头时它总在你后面', tell: '它从不呼吸，也不在他人视线内' },
  ],
  clearCondition: '在终点站前让车厢人数回到四人且无人应答广播',
  cost: '必须留下一个同行者的名字，被留下的人不会再被任何人记得',
  mechanism: '每次停站后，玩家需要在三十秒内决定把谁算作「那一个」；算错则人数永久多一。',
  checks: [
    { name: '沉着', dc: 13, fail: '短暂失去对时间的判断，错过下一次停站提示' },
    { name: '观察', dc: 11, fail: '无法辨认影子的延迟' },
  ],
  npcs: [
    { name: '老张', identity: '同车的夜班保安', knows: '终点站的旧称', lie: '他坚称自己每天坐这班车' },
    { name: '周宁', identity: '跑错方向的实习记者', knows: '刻字人的身份线索', lie: '说自己是第一次上车' },
  ],
  opening: '车门在你身后合上，空调的声音停了。广播说：下一站，终点。你数了一遍车厢里的人，又一次，数出来的永远不一样。',
};

const r = validateInstance(good, params);
check('完整副本通过校验', r.ok, r.ok ? '' : r.reason);

if (r.ok) {
  const md = toMarkdown(r.data);
  check('Markdown 含标题', md.includes('# 末班车不来'));
  check('Markdown 含 5 条明示规则', r.data.rules.explicit.length === 5);
  check('Markdown 含种子', md.includes(params.seed));
  check('Markdown 含通关条件', md.includes('通关条件'));
}

console.log('== 拒绝不合格输入 ==');
{
  const noTitle = { ...good, title: '' };
  check('缺标题被拒', validateInstance(noTitle, params).reason === 'title');

  const shortPremise = { ...good, premise: '太短' };
  check('背景过短被拒', validateInstance(shortPremise, params).reason === 'premise');

  const tooFewRules = { ...good, rules: { ...good.rules, explicit: ['只有一条'] } };
  check('明示规则条数不足被拒', validateInstance(tooFewRules, params).reason === 'rules.explicit');

  const tooManyRules = { ...good, rules: { ...good.rules, explicit: ['1', '2', '3', '4', '5', '6'] } };
  check('明示规则过多被拒', validateInstance(tooManyRules, params).reason === 'rules.explicit');

  const fewEntities = { ...good, entities: good.entities.slice(0, 2) };
  check('实体不足 3 个被拒', validateInstance(fewEntities, params).reason === 'entities');

  const noCost = { ...good, cost: '' };
  check('缺代价被拒', validateInstance(noCost, params).reason === 'cost');

  const noMechanism = { ...good, mechanism: '' };
  check('缺机制被拒', validateInstance(noMechanism, params).reason === 'mechanism');

  check('null 被拒', validateInstance(null, params).ok === false);
  check('数组被拒', validateInstance([], params).ok === false);
  check('字符串被拒', validateInstance('文本', params).ok === false);
}

console.log('== 归一并夹紧非法值 ==');
{
  const odd = {
    ...good,
    checks: [{ name: '某检定', dc: 999, fail: 'x' }, { name: '另一', dc: -5, fail: 'y' }, { name: '', dc: 10 }],
    entities: [...good.entities, { name: '', form: '' }],
  };
  const rr = validateInstance(odd, params);
  check('DC 上界夹到 30', rr.data.checks[0].dc === 30, String(rr.data.checks[0]?.dc));
  check('DC 下界夹到 5', rr.data.checks[1].dc === 5, String(rr.data.checks[1]?.dc));
  check('无名检定被过滤', rr.data.checks.length === 2);
  check('无意义实体被过滤', rr.data.entities.length === 3);
}

console.log('== 去除模型自带的序号 ==');
{
  // 实测：模型会在规则文本里自己写「1. 」「R2：」「(3) 」，
  // 而前端和 Markdown 都会再加一层序号，结果渲染成「1. 1. 必须…」。
  const striped = validateInstance(
    {
      ...good,
      rules: {
        explicit: [
          '1. 离园前必须还清所有欠款',
          '2、若旋转木马出现第四匹请立刻停止移动',
          'R3：禁止跨出园区',
          '(4) 若身上有欠条墨迹请擦干净',
          '5）广播出现时原地等待',
        ],
        implicit: ['R1 每次抵债债务增加一成', '2. 第四匹是支付通道关闭信号', '（3）物理规则暂时改变'],
        mutable: '可变',
      },
    },
    params
  );
  check('去序号后仍通过校验', striped.ok, striped.ok ? '' : striped.reason);
  if (striped.ok) {
    const r0 = striped.data.rules.explicit;
    check('剥掉「1. 」', r0[0] === '离园前必须还清所有欠款', r0[0]);
    check('剥掉「2、」', r0[1] === '若旋转木马出现第四匹请立刻停止移动', r0[1]);
    check('剥掉「R3：」', r0[2] === '禁止跨出园区', r0[2]);
    check('剥掉「(4) 」', r0[3] === '若身上有欠条墨迹请擦干净', r0[3]);
    check('剥掉「5）」', r0[4] === '广播出现时原地等待', r0[4]);
    check('隐性规则也剥序号', striped.data.rules.implicit[0] === '每次抵债债务增加一成', striped.data.rules.implicit[0]);
  }
}

console.log('== 规则取反闸门 ==');
{
  // 实测踩到的真实坏输出：模型把「必须 X」的取反直接当成下一条规则。
  // 那不是矛盾，是无解——玩家一眼看出不可能同时遵守，副本立刻失去意义。
  const mustCatch = [
    ['完全取反', ['乘坐旋转木马必须在第三个孩子处停车', '乘坐旋转木马禁止在第三个孩子处停车']],
    ['一具体一笼统', ['工牌必须挂在左胸', '工牌禁止挂在任何胸前位置']],
    // 反义词成对：两条都没有否定词，极性相同，旧的判据会整个跳过。
    // 这是 2026-12-04 上线后真实生成出来的（seed=PUBLIC01）。
    ['反义动作打车', ['若旋转木马在第 3 个座位处停下，请立刻上车', '若旋转木马在第 3 个座位处停下，请立刻下车']],
    ['反义动作进出', ['未支付代价者在午夜后必须进入旋转木马区', '未支付代价者在午夜后必须离开旋转木马区']],
  ];
  for (const [name, rules] of mustCatch) {
    check(`抓到 ${name}`, findMirroredRules(rules).length > 0, JSON.stringify(findMirroredRules(rules)));
  }

  // 这些是「各自合理、特定情形下要求相反」的正常冲突，绝不能误伤
  const mustPass = [
    ['条件不同', ['白天必须打开值班室的门', '听见广播提示音之后禁止打开值班室的门']],
    ['主体不同', ['必须回答广播里的每一次点名', '听见有人叫你本名时必须保持沉默']],
    ['互不相关', ['必须全程停留在最后一节车厢', '禁止与穿深色制服的乘务员对视超过三秒', '若听到广播报出你的本名，立刻低头数到十']],
    // 真实好样本（seed=PUBLIC01 的第 1、2 条）：严禁进入 + 一旦进入严禁离开。
    // 相似度 0.773，是「进门就锁门」这种有意义的陷阱，不是把规则取反，必须放过。
    ['进门即锁门的陷阱', ['未支付代价者，严禁进入旋转木马区', '未支付代价者，一旦进入旋转木马区严禁离开']],
  ];
  for (const [name, rules] of mustPass) {
    check(`放过 ${name}`, findMirroredRules(rules).length === 0, JSON.stringify(findMirroredRules(rules)));
  }

  // 校验流程里也要真的拦住
  const mirroredInstance = { ...good, rules: { ...good.rules, explicit: ['必须在第三个孩子处停车', '禁止在第三个孩子处停车', '规则三', '规则四', '规则五'] } };
  check('校验流程拦住取反规则', validateInstance(mirroredInstance, params).reason === 'rules.mirrored');
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
