// 跨模块共享的输入状态：Shift/Ctrl 按下状态与树节点拖拽中的粒子 id 集合，
// 被 main / gizmo / interaction / tree 共用。单独一个文件是为了避开循环依赖。

export let shiftHeld = false;
export function setShiftHeld(value) { shiftHeld = value; }

// Ctrl：操作过程中的**吸附**修饰键。
// 单独记一份是因为键盘事件在 main.js 里，而用它的是 interaction.js——
// 它要在任意 pointermove 里读，不能靠事件对象带的修饰键（拖动中不产生键盘事件）。
export let ctrlHeld = false;
export function setCtrlHeld(value) { ctrlHeld = value; }

/** 吸附是否生效（当前等于「Ctrl 按下」；独立成函数便于以后加别的修饰键） */
export function snapHeld() { return ctrlHeld; }

let dragIds = null;
export function getDragIds() { return dragIds; }
export function setDragIds(value) { dragIds = value; }