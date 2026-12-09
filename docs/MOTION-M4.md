# 音匣动效替换说明（给 MiniMax M4 的入场设计）

音匣 0.5.0 把所有「入场 / 过渡」动画收敛到两层，组件本身不再内嵌动画细节。

## 1. 默认实现

| 文件 | 作用 |
| --- | --- |
| `src/renderer/src/motion-pack.css` | **唯一替换区**：`--mo-*` 时长/缓动/位移 token + `mo-*` keyframes |
| `src/renderer/src/motion.ts` | 运行期注册与切换（`window.yinxiaMotion`），档位 three-way（full/reduced/off） |

组件里只用四个类名，替换时保持不变即可：

- `.mo-panel` 左栏、右侧队列、设置块的入场
- `.mo-row` 曲库行、封面卡、文件夹行、队列行
- `.mo-dialog` 右键菜单、封面选择器
- `.mo-view` 主视图切换

## 2. 三种替换方式

**A. 直接改 CSS（最省事）**

改 `motion-pack.css` 的 `@keyframes mo-panel-in` 等，以及 `:root` 里的 `--mo-dur` / `--mo-ease` / `--mo-enter-shift`。

**B. 运行期注入（不改源码，便于试）**

```js
window.yinxiaMotion.register({
  id: 'm4-entrance',
  name: 'M4 入场',
  css: `:root{--mo-dur:.42s;--mo-ease:cubic-bezier(.2,.8,.2,1)}
        @keyframes mo-panel-in{from{opacity:0;transform:translate3d(-24px,0,0)}to{opacity:1;transform:none}}`
})
window.yinxiaMotion.setPack('m4-entrance')
```

**C. 持久化**：设置 `appearance.motionPack = 'm4-entrance'`（`settings:set`），重启后自动生效。

## 3. 约束

- 只动 `transform` / `opacity` / `filter`，别动布局属性（避免抖动）
- `html[data-motion='reduced']` 下不得有位移与缩放；`off` 下必须完全静止（`motion-pack.css` 已内置兜底）
- 列表逐行延迟用内联 `animation-delay: calc(var(--mo-stagger) * index)`，不要写死在 keyframes 里
