# 寻找低属带曲面

同一闭辫可以给出不同属的曲面。以表中的 `5_2` 为例，`AAABaB` 有 3 个圆盘和 6 条带，逐字构造得到属 2。变换给出四条带 `(1,2) (1,2) (2,3) (1,3)`，末带跨过第 2 个圆盘。欧拉示性数变成 −1，边界仍是同一条结，新曲面属为 1。若仅将新词展开后重新逐字建模，又会多出两条带。

## 实现约定

[reduce.ts](../app/src/math/reduce.ts) 只接收普通 Artin 辫。省略股数信息会丢失空闲股，尤其是末尾高编号生成元消掉之后。多扭带代码 `A2A2A2` 不属于这一输入域。

对 $1 \le i < j \le n$，定义

$$
a(i,j)=\sigma_{j-1}\cdots\sigma_{i+1}\sigma_i\sigma_{i+1}^{-1}\cdots\sigma_{j-1}^{-1}.
$$

每一项 $a(i,j)^{\pm1}$ 只贴一条半扭带。负号只把中间的 $\sigma_i$ 变成 $\sigma_i^{-1}$。这一顺序对应 [Birman、Ko 与 Lee 的带生成元表示，式 (4) 和命题 2.1](https://arxiv.org/pdf/math/9712211)（`arXiv:math/9712211`）。对 $i<j<k$，令 $x=a(j,k), y=a(i,j), z=a(i,k)$，则 $xy=yz=zx$。将任意一组 $uv=pq$ 化成循环关系 $uvq^{-1}p^{-1}=1$，在四个位置切开，再处理逆关系，即可生成含异号项的二字替换。端点互异且不交错的两条弦可以交换。另允许相邻逆元消去及全词循环移位，后者是共轭。

在 BKL 带生成元理论的最新进展中，[Capovilla-Searle、Ito、Kawamuro 与 Sorsen（2025），*On the negative band number*](https://arxiv.org/abs/2504.17637)（`arXiv:2504.17637`）利用 BKL 左标准型研究了辫字、共轭类与链环的负带数（negative band number，即 $a(i,j)^{-1}$ 的最少出现次数）。该工作借助负带数在辫群上建立滤过，刻画强拟正（strongly quasipositive，负带数为 $0$）与几乎强拟正辫的共轭类，并给出了稳定化与分数 Dehn 扭转系数的估计。本实现的启发式优先保留纯正/纯负带组合与更少符号切换，例如 `9_35` 经外侧翻转与 BKL 约化后可直接消去全部负带，化为 6 条正 BKL 带（强拟正表示）。

### 外侧翻转（flype）

在线性和首尾消去后，程序还检查两端是否存在 $s^k X s^e Y$，其中 $s$ 是最外侧生成元，$k\ne0$，$e=\pm1$，$X,Y$ 均不含该生成元及其逆。可将它换成 $s^e X s^k Y$。这一步只对原本的相邻生成元施行，且每条搜索路径至多用一次。它保持闭包的有向链环型，允许改变辫子的共轭类。

证明可取 $s=\sigma_{n-1}$，另一侧由 Garside 半扭共轭得到。先循环移位使 $Y$ 在前。置 $t=\sigma_n$，$p=k-e$。利用 Markov 稳定化、两个辫群等式及循环移位，有

$$
\begin{aligned}
Y s^k X s^e &\sim Y s^e t^e s^p X s^e \\
&=t^p Y s^e X t^e s^e \\
&\sim Y s^e X t^e s^e t^p \\
&=Y s^e X s^p t^e s^e \\
&\sim Y s^e X s^k.
\end{aligned}
$$

这里 $t$ 和 $X,Y$ 中所有生成元可交换。最后一行去掉新增的股。参见 [Lipshitz、Ng 与 Sarkar，定义 2.2 及式 (2.1)](https://sites.math.duke.edu/~ng/math/papers/olga.pdf)。

## 结果与适用范围

[van Garderen 与 van Wijk（2013），第 3 节](https://archive.bridgesmathart.org/2013/bridges2013-453.pdf) 报告其方法对十交叉以内的 249 个结有一项未达到表列属，即 `9_35`。本实现对 `AABaBBCbbDcBDC` 先做外侧翻转，得到 `aBAABBCbbDcBDC`。经后续等式和消去，可得到六条正带

`(2,4) (1,3) (3,4) (4,5) (1,5) (1,2)`。

这给出 5 个盘、6 条带、1 条边界，属从 5 降到 1。Alexander 多项式按最低幂平移后为 $7t^2-13t+7$，其跨度一半也为 1。单分量结满足 [Alexander 跨度下界](https://knotinfo.org/linkinfo/descriptions/3_genus.html)

$$
\tfrac12 \operatorname{span}\Delta_K \le g(K) \le g(F).
$$

上下界相遇时就能确定结属。这个判据不直接用于多分量链环。在表内 249 项的测试中，搜索只拿精确计算的跨度一半作停止目标，随后比对结果和表中读数。74 项原已达到该属，余下 175 项全部下降到该值。共访问 9,965 个出队状态，生成 1,332 步变换，其中 67 步为外侧翻转。结果是对这些输入闭包的抽象带曲面的校验。它不保证目录编号独立无误，也不证明渲染时任意平滑参数都无几何自交。

## 预算与复核

- `reduceBands(generators, strands, targetGenus?)` 先用栈线性消去，再把首尾逆元消掉。算法接口上限为 127 股、8,192 个有符号生成元。若仍超过 48 条带，跳过组合搜索。达到停止目标、零属或带数等于指数和的绝对值时可提前结束。
- 以最小循环移位去重。按条带数、相近的逆元、正负号变化次数排序，同级先进先出。包括队列在内最多保留 8,192 个不同状态。长度及状态预算截断时返回已获最短候选并标记 `limited`。即使未截断，有限移动集也未必遍历同结的所有辫表示。外部传入的目标本身不会证明最小性。
- `expandBands(bands)` 返回 Artin 有符号下标，保留输入股数是调用者的责任。展开长度上限为 262,144。超出参数范围时抛出 `RangeError`。
- `steps` 记录每个交换、消去或翻转。普通步从零基位置 `at` 取两项换成 `replacement`。若 `at` 是末项，先将末项移到头部，替换前两项。带 `flype: true` 的步先左移 `at` 项，再按上式翻转，记录的 `replacement` 是所得整词。
- `exportBandsearchRecord(input)` 导出版本 1 的 `BandsearchRecord` JSON 记录（包含 `originalWord`、`strands`、`initialBands`、`bands`、约化前后盘数/带数/欧拉示性数/连通分量/边界分量/属、不变量核验状态与多步变换历史）；[invariants.ts](../app/src/math/invariants.ts) 中的 `verifyReductionInvariants(originalGens, originalStrands, reducedBands)` 对约化前后非空精确不变量（`determinant`、`alexander`、`jones` 等）做一致交叉复核。

在 `app/` 运行 `node --test tests/reduce.test.mjs`。[校验程序](../app/tests/reduce.test.mjs) 通过自由群上的 Artin 作用逐个核对局部等式，检查翻转前提与稳定化等式，独立重放路径。再将输出展开，比对 Alexander 与 Jones 多项式、行列式及边界分量数，并以曲面端口的循环顺序复算属。额外测试覆盖确定性随机短词、镜像、逆词、孤盘、空辫、超限和非法参数。
