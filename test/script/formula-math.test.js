import { describe, expect, it } from 'vitest';
import { color } from '../../src/script/color.js';
import { vec2, vec3, vec4 } from '../../src/script/vec.js';
import {
  createExpressionRunner, createObjectState, evalExpressionValue, parseProgram,
  runTopLevel, runSetup, runProcessFrame, vmUnsupported,
} from '../../src/script/script-lang.js';

const context = { t: 0, duration: 100, vars: {} };

describe('脚本公式与播放端数值语义', () => {
  it.each([
    ['polar(2, 0)', vec3(2, 0, 0)],
    ['polar(2, 0, -4)', vec3(2, -4, 0)],
    ['spherical(2, 0, 0)', vec3(2, 0, 0)],
    ['hypot(3,4)', 5],
    ['math.hypot(2,3,6)', 7],
    ['hypot(1e308,1e308)', Infinity],
    ['length(vec2(3,4))', 5],
    ['math.length(vec3(2,3,6))', 7],
    ['length(vec4(1,2,2,4))', 5],
    ['distance(vec2(-1,0),vec2(2,4))', 5],
    ['math.distance(vec3(1,2,3),vec3(3,5,9))', 7],
    ['distance(vec4(1,2,3,4),vec4(2,4,5,8))', 5],
    ['math.hsv(-1/3,1,1)', vec3(0, 0, 1)],
    ['hsv(0.5,2,0.5)', vec3(0, 0.5, 0.5)],
    ['hsv(2,-1,2)', vec3(1, 1, 1)],
    ['rgb(-2,0.5,3)', vec3(-2, 0.5, 3)],
    ['mix(1,3,2)', 5],
    ['math.mix(vec2(0,1),vec2(2,3),0.5)', vec2(1, 2)],
    ['mix(rgb(0,0.25,1),math.rgb(1,0.75,0),0.25)', vec3(0.25, 0.375, 0.75)],
    ['mix(vec4(0,0,0,0),vec4(2,4,6,8),0.5)', vec4(1, 2, 3, 4)],
    ['mix(color(0,1,0,0.5),color(1,0,0.75,1),2)', color(2, -1, 1.5, 1.5)],
    ['bezier(0,2,0,0.5)', 1],
    ['math.bezier(0,0,0,1,2)', 8],
    ['math.bezier(vec2(0,0),vec2(1,2),vec2(2,0),0.5)', vec2(1, 1)],
    ['bezier(vec3(0,0,0),vec3(1,2,3),vec3(2,0,6),0.5)', vec3(1, 1, 3)],
    ['bezier(vec4(0,0,0,0),vec4(0,0,0,0),vec4(0,0,0,0),vec4(8,16,24,32),0.5)', vec4(1, 2, 3, 4)],
  ])('%s 在 UV、setup 和 process 字节码中计算一致', (source, expected) => {
    const runner = createExpressionRunner(source);
    expect(runner.evalValue(context)).toEqual(expected);
    expect(runner.evalValue(context)).toEqual(expected);

    const program = parseProgram(`
      let setupValue, processValue
      func setup() { setupValue = ${source} }
      func process() { processValue = ${source} }
    `);
    expect(vmUnsupported(program)).toBe(false);
    const state = createObjectState(0);
    runTopLevel(program, state, context);
    runSetup(program, state, context);
    runProcessFrame(program, state, { ...context, fastMath: true });
    expect(state.globals.get('setupValue')).toEqual(expected);
    expect(state.globals.get('processValue')).toEqual(expected);
    expect(program._vmUnsupported).not.toBe(true);
  });

  it('极坐标和球坐标以 +X 为起点、向 +Z 增加方位角', () => {
    const polar = evalExpressionValue('polar(4, HALF_PI, 2)', context);
    expect(polar.x).toBeCloseTo(0);
    expect(polar.y).toBe(2);
    expect(polar.z).toBeCloseTo(4);
    const spherical = evalExpressionValue('spherical(4, HALF_PI, QUARTER_PI)', context);
    expect(spherical.x).toBeCloseTo(0);
    expect(spherical.y).toBeCloseTo(2 * Math.sqrt(2));
    expect(spherical.z).toBeCloseTo(2 * Math.sqrt(2));
  });

  it('旧脚本中同名变量和参数仍可读取，函数调用指向内建', () => {
    const program = parseProgram(`
      let distance = 2, result, setupResult
      func measure(length) {
        const rgb = 4
        return distance + length + rgb + length(vec2(3,4))
      }
      func setup() { setupResult = measure(3) }
      func process() { result = measure(3) + distance(vec2(0,0), vec2(3,4)) }
    `);
    const state = createObjectState(0);
    runTopLevel(program, state, context);
    runSetup(program, state, context);
    runProcessFrame(program, state, context);
    expect(state.globals.get('setupResult')).toBe(14);
    expect(state.globals.get('result')).toBe(19);
    expect(program._vmUnsupported).not.toBe(true);
    expect(() => parseProgram('func distance(a,b) { return a*b }')).toThrow(/reserved name/);
    expect(() => parseProgram('let sin = 1')).toThrow(/reserved name/);
  });

  it.each([
    ['polar(1)', /polar expects/],
    ['polar(1,2,undefined)', /polar requires a num/],
    ['spherical(1,2)', /spherical expects/],
    ['hypot(1,2,3,4)', /hypot expects/],
    ['math.hypot(vec2(1,2),3)', /hypot requires a num/],
    ['length(2)', /length requires one vector/],
    ['length([3,4])', /length requires one vector/],
    ['math.distance(vec2(1,2),vec3(1,2,3))', /distance requires two matching vectors/],
    ['rgb(1,2)', /rgb expects/],
    ['hsv(1,true,3)', /hsv requires a num/],
    ['mix(vec3(0,0,0),color(1,1,1,1),0.5)', /mix requires two numbers/],
    ['mix(0,1,false)', /mix requires a num/],
    ['bezier(1,2,3)', /bezier expects/],
    ['bezier(vec2(1,2),vec3(2,3,4),vec2(0,0),0.5)', /bezier requires matching/],
    ['bezier(1,2,3,true)', /bezier requires a num/],
    ['bezier(1,2,3,undefined,0.5)', /bezier requires matching/],
  ])('%s 拒绝不匹配的参数', (source, message) => {
    expect(() => evalExpressionValue(source, context)).toThrow(message);
    const program = parseProgram(`func process() { ${source} }`);
    expect(vmUnsupported(program)).toBe(false);
    expect(() => runProcessFrame(program, createObjectState(0), context)).toThrow(message);
  });
});
