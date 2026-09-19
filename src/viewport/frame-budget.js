// 场景渲染的每帧预算：拖动播放头时主循环用它决定「这一次画不画」。
//
// 规则：上一次「场景更新 + renderer.render」耗时超过预算 → 跳过一次（只跳场景，标尺/时间显示/音频
// 照常每帧走），下一帧再画最新时刻。目的不是把画面做流畅，而是别让重场景把主线程排满，
// 保证指针与标尺跟手。纯计算，可单测；真正用它的是 main.js 的 animate。

/** 最小预算：按 60Hz 给。显示器更快（refreshHz 更大）时仍按 60Hz，避免高刷屏被过度跳帧。 */
export const MIN_SCENE_BUDGET_MS = 1000 / 60;

/** 该刷新率下的场景预算（毫秒）。refreshHz 非法（≤0/NaN）时回退最小预算。 */
export function sceneBudgetMs(refreshHz) {
  const hz = Number(refreshHz);
  if (!Number.isFinite(hz) || hz <= 0) return MIN_SCENE_BUDGET_MS;
  return Math.max(MIN_SCENE_BUDGET_MS, 1000 / hz);
}

/** 这次场景耗时是否超预算（超了：下一帧跳过场景，把主线程让给输入）。 */
export function overSceneBudget(costMs, budgetMs) {
  if (!Number.isFinite(costMs)) return false;
  const b = Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : MIN_SCENE_BUDGET_MS;
  return costMs > b;
}
