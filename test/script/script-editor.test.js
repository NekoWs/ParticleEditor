import { describe, it, expect } from 'vitest';
import { EditorState } from '@codemirror/state';
import { StringStream, highlightingFor, syntaxHighlighting, ensureSyntaxTree, getIndentation, indentUnit, IndentContext } from '@codemirror/language';
import { tags, getStyleTags } from '@lezer/highlight';
import {
  scriptLanguage,
  scriptHighlightStyle,
  scriptCompletionSource,
  scriptIndentService,
  staticScriptDiagnostics,
  SCRIPT_THIS_FIELDS,
} from '../../src/ui/script-editor.js';
import { parseProgram } from '../../src/script/script-lang.js';

/** 用 StreamLanguage 的 stream parser 直接跑 tokenizer，返回 [style, text] 列表。 */
function tokenize(src) {
  const stream = new StringStream(src, 4, 2);
  const state = scriptLanguage.streamParser.startState();
  const out = [];
  while (stream.pos < src.length) {
    const start = stream.pos;
    stream.start = start; // 与 CodeMirror readToken 一致：每次 token 前重置 current() 起点
    const style = scriptLanguage.streamParser.token(stream, state);
    if (stream.pos === start) {
      stream.next();
      out.push([null, src.slice(start, stream.pos)]);
      continue;
    }
    out.push([style, src.slice(start, stream.pos)]);
  }
  return out;
}

function styleFor(src, text) {
  const hit = tokenize(src).find(([, t]) => t === text);
  return hit ? hit[0] : undefined;
}

/** 构造一个接近 CodeMirror 补全插件传参的 context。 */
function completionContext(doc, pos) {
  const state = EditorState.create({ doc });
  return {
    state,
    pos,
    matchBefore(re) {
      const text = doc.slice(0, pos);
      const m = text.match(re);
      return m ? { from: pos - m[0].length, to: pos, text: m[0] } : null;
    },
  };
}

function completionLabels(ctx, fx = {}) {
  const result = scriptCompletionSource(fx)(ctx);
  return result ? result.options.map((o) => o.label) : null;
}

describe('script-editor highlighting', () => {
  it('方法调用 arr.push 的 push 标记为 function 且能被高亮样式匹配到', () => {
    expect(styleFor('arr.push(1)', 'push')).toBe('function');

    // 旧实现：tags.function 是修饰符（无 .id），HighlightStyle 永远匹配不到。
    const state = EditorState.create({
      doc: 'arr.push(1)',
      extensions: [scriptLanguage, syntaxHighlighting(scriptHighlightStyle)],
    });
    expect(highlightingFor(state, [tags.function(tags.variableName)])).toBeTruthy();
  });

  it('this.<field> 标记为 propertyName', () => {
    expect(styleFor('this.color', 'color')).toBe('propertyName');
    expect(styleFor('this.pos.x = 1;', 'pos')).toBe('propertyName');
    expect(styleFor('this.pos.x = 1;', 'x')).toBe('propertyName');
  });

  it('内置函数调用标记为 function', () => {
    expect(styleFor('sin(0.5)', 'sin')).toBe('function');
  });

  it('func setup() 中的 setup 按函数名着色', () => {
    expect(styleFor('func setup() {}', 'setup')).toBe('function');
    expect(styleFor('func tick() {}', 'tick')).toBe('function');
    expect(styleFor('func process() {}', 'process')).toBe('function');
  });

  it('this.spawn 的 spawn 按函数着色', () => {
    expect(styleFor('this.spawn()', 'spawn')).toBe('function');
  });

  it('apply 块内裸粒子字段（color）按属性着色，color(...) 调用仍按函数', () => {
    expect(styleFor('p.apply { color = 1 }', 'color')).toBe('propertyName');
    expect(styleFor('p.apply { color(1, 0, 0, 1) }', 'color')).toBe('function');
    expect(styleFor('p.apply { color = 1 }', 'apply')).toBe('function');
  });

  it('lambda 隐式参数 it 标记为 itParam（加粗）', () => {
    expect(styleFor('repeat(4, { it })', 'it')).toBe('itParam');
    expect(scriptLanguage.tokenTable.resolve('itParam')).toBeTruthy();
  });

  it("tokenTable 把 'function' 解析为具体节点（非 0）", () => {
    expect(scriptLanguage.tokenTable.resolve('function')).toBeTruthy();
    expect(scriptLanguage.tokenTable.resolve('propertyName')).toBeTruthy();
  });

  it('语法树中 push 节点带 function(variableName) 标签（token→tag 全链路）', () => {
    const state = EditorState.create({ doc: 'arr.push(1)', extensions: [scriptLanguage] });
    const tree = ensureSyntaxTree(state, state.doc.length, 100);
    const pushPos = state.doc.toString().indexOf('push');
    const rule = getStyleTags(tree.resolveInner(pushPos + 1, 0));
    expect(rule && rule.tags).toContain(tags.function(tags.variableName));
  });
});

describe('script-editor completion', () => {
  it('补全列表包含 this', () => {
    const labels = completionLabels(completionContext('thi', 3));
    expect(labels).toContain('this');
  });

  it('未输入 this. 时不把 this 字段（如 time/particles）作为普通标识符补全', () => {
    const doc = 'this.time = 1; this.particles = 1;';
    // 光标停在第二个 this 之后（普通补全路径，非 this. 路径）
    const labels = completionLabels(completionContext(doc, doc.indexOf('this.particles') + 4));
    expect(labels).not.toContain('time');
    expect(labels).not.toContain('particles');
  });

  it('输入 this. 后补全 this 字段', () => {
    const doc = 'this.';
    const labels = completionLabels(completionContext(doc, doc.length));
    for (const field of SCRIPT_THIS_FIELDS) expect(labels).toContain(field);
  });

  it('全部新内建可补全，math. 列出播放端支持的别名', () => {
    const labels = completionLabels(completionContext('hsv', 3));
    const formulas = ['rgb', 'hsv', 'mix', 'hypot', 'length', 'distance', 'bezier'];
    expect(labels).toEqual(expect.arrayContaining([...formulas, 'polar', 'spherical']));
    expect(completionLabels(completionContext('math.', 5)).sort()).toEqual(formulas.sort());
  });
});

describe('script-editor typed dot completion', () => {
  it.each([
    ['spherical(2,1,0)', 'x'],
    ['math.hsv(0,1,1)', 'r'],
    ['mix(color(0,0,0,1),color(1,0,0,1),0.5)', 'hue'],
    ['bezier(vec2(0,0),vec2(1,1),vec2(2,0),0.5)', 'normalize'],
  ])('%s 的返回值可按类型补全', (source, member) => {
    const doc = 'let result = ' + source + '\nfunc setup() {\nresult.\n}';
    const labels = completionLabels(completionContext(doc, doc.indexOf('result.') + 7), { source: doc });
    expect(labels).toContain(member);
  });

  it('顶层 let arr = [] 后 arr. 补全数组方法', () => {
    const doc = 'let arr = []\nlet num = 1\nfunc setup() {\narr.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('arr.') + 4), fx);
    expect(labels).toContain('push');
    expect(labels).toContain('remove');
    expect(labels).toContain('slice');
    expect(labels).not.toContain('this');
  });

  it('顶层 num 不弹方法补全', () => {
    const doc = 'let arr = []\nlet num = 1\nfunc setup() {\nnum.\n}';
    const fx = { source: doc };
    expect(completionLabels(completionContext(doc, doc.indexOf('num.') + 4), fx)).toBeNull();
  });

  it('process 中可继承顶层 let arr 类型', () => {
    const doc = 'let arr = []\nlet num = 1\nfunc process() {\narr.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('arr.') + 4), fx);
    expect(labels).toContain('push');
    expect(labels).toContain('reverse');
  });

  it('process 中 num. 不弹方法补全', () => {
    const doc = 'let arr = []\nlet num = 1\nfunc process() {\nnum.\n}';
    const fx = { source: doc };
    expect(completionLabels(completionContext(doc, doc.indexOf('num.') + 4), fx)).toBeNull();
  });

  it('数组字面量里不弹补全（回车会把补全名插进 []，实测过）', () => {
    // 光标夹在自动补出的空方括号中间
    const d1 = 'func setup() {\np = this.spawn()\np.pos = []\n}';
    expect(completionLabels(completionContext(d1, d1.indexOf('[]') + 1), { source: d1 })).toBeNull();
    // 字面量里的逗号后面
    const d2 = 'func setup() {\np.pos = [1,]\n}';
    expect(completionLabels(completionContext(d2, d2.indexOf('[1,]') + 3), { source: d2 })).toBeNull();
    // 嵌套字面量
    const d3 = 'func setup() {\nlet a = [[]]\n}';
    expect(completionLabels(completionContext(d3, d3.indexOf('[[]]') + 2), { source: d3 })).toBeNull();
    // 对象字面量里的数组参数同理
    const d4 = 'func setup() {\nthis.spawn({ pos: [] })\n}';
    expect(completionLabels(completionContext(d4, d4.indexOf('pos: []') + 'pos: ['.length), { source: d4 })).toBeNull();
  });

  it('下标访问的方括号里照常补全（this.particles[ ]、arr[ ] 不能被误伤）', () => {
    const d1 = 'func setup() {\nlet n = this.particles[]\n}';
    const l1 = completionLabels(completionContext(d1, d1.indexOf('particles[]') + 'particles['.length), { source: d1 });
    expect(l1).not.toBeNull();
    expect(l1).toContain('print');
    const d2 = 'func setup() {\nlet z = [1, 2]\nlet n = z[]\n}';
    const l2 = completionLabels(completionContext(d2, d2.lastIndexOf('z[]') + 2), { source: d2 });
    expect(l2).not.toBeNull();
    expect(l2).toContain('vec3');
    // 函数调用的圆括号里也要照常补全
    const d3 = 'func setup() {\nprint()\n}';
    const l3 = completionLabels(completionContext(d3, d3.indexOf('print()') + 'print('.length), { source: d3 });
    expect(l3).not.toBeNull();
    expect(l3).toContain('vec3');
  });

  it('process 中局部 let arr = [1,2] 后 arr. 补全数组方法', () => {
    const doc = 'func process() {\nlet arr = [1,2];\narr.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('arr.') + 4), fx);
    expect(labels).toContain('insert');
    expect(labels).toContain('size');
  });

  it('向量变量补全分量，vec3 不出现 w', () => {
    const doc = 'let p = vec3(1,2,3)\nfunc setup() {\np.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('p.') + 2), fx);
    expect(labels).toContain('x');
    expect(labels).toContain('z');
    expect(labels).not.toContain('w');
  });

  it('for-of 循环变量 p 推断为 particle，p. 补全 pos 等', () => {
    const doc = 'func process() {\nfor (const p of this.particles) {\np.\n}\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('p.') + 2), fx);
    expect(labels).toContain('pos');
    expect(labels).toContain('color');
    expect(labels).toContain('velocity');
    expect(labels).toContain('scale');
    expect(labels).toContain('kill');
  });

  it('setup 中 p = this.spawn() 推断 p 为 particle，p. 补全 pos 等', () => {
    const doc = 'func setup() {\np = this.spawn()\np.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('p.') + 2), fx);
    expect(labels).toContain('pos');
    expect(labels).toContain('color');
    expect(labels).toContain('velocity');
    expect(labels).toContain('scale');
    expect(labels).toContain('kill');
  });

  it('循环体内的局部变量不泄漏到循环外', () => {
    const doc = 'func setup() {\nfor (i = 0; i < 200; i++) {\np = this.spawn()\n}\np.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.lastIndexOf('p.') + 2), fx);
    expect(labels).toBeNull();
  });

  it('this.particles. 补全 size()', () => {
    const doc = 'func process() {\nthis.particles.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('this.particles.') + 'this.particles.'.length), fx);
    expect(labels).toContain('size');
  });

  it('this. 补全 spawn() 方法', () => {
    const doc = 'func setup() {\nthis.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('this.') + 'this.'.length), fx);
    expect(labels).toContain('spawn');
    expect(labels).toContain('time');
  });

  it('粒子 p. 补全 apply 与 kill', () => {
    const doc = 'func setup() {\np = this.spawn()\np.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.lastIndexOf('p.') + 2), fx);
    expect(labels).toContain('apply');
    expect(labels).toContain('kill');
    expect(labels).toContain('pos');
  });

  it('vec3 变量补全方法（rotateX 等），vec2 不出现 rotateX', () => {
    const doc3 = 'let v = vec3(1,2,3)\nfunc setup() {\nv.\n}';
    const labels3 = completionLabels(completionContext(doc3, doc3.lastIndexOf('v.') + 2), { source: doc3 });
    expect(labels3).toContain('rotateX');
    expect(labels3).toContain('x');
    expect(labels3).not.toContain('w');

    const doc2 = 'let v = vec2(1,2)\nfunc setup() {\nv.\n}';
    const labels2 = completionLabels(completionContext(doc2, doc2.lastIndexOf('v.') + 2), { source: doc2 });
    expect(labels2).not.toContain('rotateX');
    expect(labels2).not.toContain('z');
  });

  it('color 变量补全方法（toRGB/red）与分量（r）', () => {
    const doc = 'let c = color(1,0,0,1)\nfunc setup() {\nc.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.lastIndexOf('c.') + 2), fx);
    expect(labels).toContain('toRGB');
    expect(labels).toContain('red');
    expect(labels).toContain('r');
  });

  it('链式接收者 p.color. 推断为 color，补全分量（a/w/alpha）与颜色方法（toRGB/shift_hue）', () => {
    const doc = 'func setup() {\np = this.spawn()\np.color.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.lastIndexOf('p.color.') + 'p.color.'.length), fx);
    expect(labels).toContain('w');
    expect(labels).toContain('a');
    expect(labels).toContain('alpha');
    expect(labels).toContain('toRGB');
    expect(labels).toContain('shift_hue');
    expect(labels).not.toContain('rotateX');
  });

  it('跨函数全局类型：setup 里 p = this.spawn() 后，process 里 p. 补全粒子成员', () => {
    const doc = 'let p\nfunc setup() {\np = this.spawn()\n}\nfunc process() {\np.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.lastIndexOf('p.') + 2), fx);
    expect(labels).toContain('pos');
    expect(labels).toContain('apply');
  });

  it('下标访问：this.particles[0]. 推断为 particle，补全粒子成员', () => {
    const doc = 'func setup() {\nthis.particles[0].\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('].') + 2), fx);
    expect(labels).toContain('pos');
    expect(labels).toContain('color');
    expect(labels).toContain('kill');
    expect(labels).toContain('apply');
  });

  it('数组字面量的下标按下标元素推断：[vec3(1,2,3)][0]. 补全向量成员', () => {
    const doc = 'func setup() {\nlet v = [vec3(1,2,3)][0].\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('][0].') + '][0].'.length), fx);
    expect(labels).toContain('rotateX');
    expect(labels).toContain('x');
    expect(labels).not.toContain('toRGB');
  });

  it('方括号组内的逗号不算语句边界：let arr = [1,2], b = arr. 仍补全数组方法', () => {
    const doc = 'func setup() {\nlet arr = [1, 2], b = arr.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.lastIndexOf('arr.') + 4), fx);
    expect(labels).toContain('push');
    expect(labels).toContain('size');
  });

  it('圆括号组内的逗号同理：print(1, arr. 仍补全数组方法', () => {
    const doc = 'func setup() {\nlet arr = [1, 2]\nprint(1, arr.\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.lastIndexOf('arr.') + 4), fx);
    expect(labels).toContain('push');
    expect(labels).toContain('reverse');
  });

  it('apply 块内裸名补全粒子字段', () => {
    const doc = 'func setup() {\np = this.spawn()\np.apply {\ncol\n}\n}';
    const fx = { source: doc };
    const labels = completionLabels(completionContext(doc, doc.indexOf('col') + 3), fx);
    expect(labels).toContain('color');
    expect(labels).toContain('pos');
  });
});

describe('script-editor lint 自定义函数', () => {
  /** 解析源码并返回静态作用域诊断消息列表（英文源文）。 */
  function diagMessages(code, fx = {}) {
    return staticScriptDiagnostics(parseProgram(code), fx).map((d) => d.msg);
  }

  it('process 调用自定义函数不报未知变量', () => {
    const code = 'func orbit(n) {\n  return n\n}\nfunc process() {\n  orbit(this.time)\n}';
    expect(diagMessages(code).filter((m) => m.includes('orbit'))).toEqual([]);
  });

  it('自定义函数递归调用自身不报未知变量', () => {
    const code = 'func fact(n) {\n  if (n <= 1) return 1\n  return n * fact(n - 1)\n}';
    expect(diagMessages(code).filter((m) => m.includes('fact'))).toEqual([]);
  });

  it('真正未声明的变量仍报 unknown variable', () => {
    const code = 'func setup() {\n  return nope\n}';
    expect(diagMessages(code).some((m) => m.includes('nope'))).toBe(true);
  });

  it('math. 公式别名通过作用域检查，但仍校验入参', () => {
    expect(diagMessages('func setup() { math.hsv(0,1,1) }')).toEqual([]);
    expect(diagMessages('func setup() { math.hsv(unknown,1,1) }')).toEqual(["unknown variable 'unknown'"]);
  });
});

describe('script-editor lint 连续声明', () => {
  function diagMessages(code, fx = {}) {
    return staticScriptDiagnostics(parseProgram(code), fx).map((d) => d.msg);
  }

  it('同一语句内靠前声明的名可被靠后声明引用', () => {
    const code = 'func setup() {\n  let a = 1, b = a + 1\n  return b\n}';
    expect(diagMessages(code)).toEqual([]);
  });

  it('同一条连续声明中重复名报 duplicate declaration', () => {
    const code = 'func setup() {\n  let a = 1, a = 2\n}';
    expect(diagMessages(code).some((m) => m.includes("duplicate declaration 'a'"))).toBe(true);
  });
});

describe('script-editor 花括号缩进', () => {
  it('函数体内缩进一层，} 行退回一层', () => {
    const doc = 'func setup() {\n  p = this.spawn()\n}';
    const state = EditorState.create({ doc, extensions: [scriptLanguage, indentUnit.of('  '), scriptIndentService] });
    expect(getIndentation(state, state.doc.line(2).from)).toBe(2);
    expect(getIndentation(state, state.doc.line(3).from)).toBe(0);
  });

  it('在 { 后换行（simulateBreak）按未闭合深度缩进', () => {
    const doc = 'func setup() {}';
    const state = EditorState.create({ doc, extensions: [scriptLanguage, indentUnit.of('  '), scriptIndentService] });
    const pos = doc.indexOf('{') + 1;
    const cx = new IndentContext(state, { simulateBreak: pos });
    expect(getIndentation(cx, pos)).toBe(2);
  });
});
