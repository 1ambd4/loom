(async () => {
  // 门闩：Rust 侧会轮询重复注入（页面导航会丢掉先前注入的脚本），
  // 已经跑起来的页面必须立刻退出，否则同一个报告会写多遍、拖动探针
  // 也会同时跑两轮互相干扰。
  // 门闩 + 就绪门：Rust 侧每 2s 轮询注入，太早注入会落在空白文档上
  // （IPC 桥还没建、React 还没挂载），那样跑一遍什么也测不到，却会把门闩
  // 占住，导致后面所有重试都直接 return —— 这正是"注入了但没有报告"的成因。
  if (window.__loomSelfCheckStarted) return;
  const gate = {
    ipc: Boolean(window.__TAURI_INTERNALS__),
    load: typeof window.__loomSelfCheckLoad,
    root: document.getElementById("root") ? document.getElementById("root").childElementCount : -1,
    ready: document.readyState,
    html: document.body ? document.body.innerHTML.length : -1,
  };
  if (!gate.ipc) return;
  let gateErr = "";
  try {
    await window.__TAURI_INTERNALS__.invoke("selfcheck_stage", { stage: "gate:" + JSON.stringify(gate) });
  } catch (error) {
    gateErr = String(error);
  }
  if (gateErr) {
    try { document.title = "GATEERR " + gateErr; } catch (e2) {}
    return;
  }
  if (gate.root <= 0) return;
  window.__loomSelfCheckStarted = true;
  // 里程碑探针：方便 Rust 侧从 stderr 看出脚本走到哪一步。
  const stage = (name) => {
    try {
      window.__TAURI_INTERNALS__.invoke("selfcheck_stage", { stage: name });
    } catch (error) {
      /* 探针失败不影响自检 */
    }
  };
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

  async function measureFrames(name, move) {
    const frames = [];
    await nextFrame();
    let last = performance.now();
    for (let n = 1; n <= 40; n++) {
      move(n);
      await nextFrame();
      const now = performance.now();
      frames.push(now - last);
      last = now;
    }
    frames.sort((a, b) => a - b);
    const medianMs = frames[Math.floor(frames.length / 2)];
    return {
      name, medianMs, worstMs: frames[frames.length - 1],
      fps: medianMs > 0 ? 1000 / medianMs : 0,
    };
  }

  stage("script-start");
  const report = {
    title: "ERROR",
    readyState: String(document.readyState),
    textLength: 0,
    svgCount: 0,
    nodeCount: 0,
    buttonLabels: [],
    ipcAvailable: false,
    textExcerpt: "",
    primitives: {
      resizeObserver: false,
      fontsReady: false,
      textBboxWidth: -1,
      screenCtm: false,
      devicePixelRatio: 0,
    },
    ipcNodeCount: null,
    ipcError: null,
    ipcViewBytes: null,
    ipcDetailOk: null,
    renderedSvgCount: 0,
    renderedNodeCount: 0,
    renderedEdgeCount: 0,
    renderedTextLength: 0,
    renderedTextExcerpt: "",
    renderedSvgWidth: 0,
    renderedSvgHeight: 0,
    renderedGraphSvgCount: 0,
    renderedTransform: null,
    renderedError: null,
    // 交互探针：在真实窗口里派发合成的 wheel/pointer 事件，验证"滚轮滚动 +
    // Ctrl+滚轮缩放 + 拖动平移"这条链路在 WebKit 上真的接通了（headless jsdom
    // 测不到事件委托、指针捕获和 SVG 坐标系）。
    interactionTransformBefore: null,
    interactionTransformAfterWheel: null,
    interactionTransformAfterDrag: null,
    interactionPlainWheelDoesNotZoom: false,
    interactionScaleChanged: false,
    interactionPanned: false,
    interactionError: null,
    diffPaneCount: 0,
    diffPaneTransforms: [],
    diffPaneViewports: [],
    diffSharedTransform: false,
    diffNodeCounts: [],
    diffStatusCounts: { added: 0, removed: 0, changed: 0 },
    diffTextExcerpt: "",
    diffError: null,
    perfSpans: [],
    perfTotalMs: 0,
    graphEffectRuns: 0,
    openIpcMs: 0,
    openGraphVisibleMs: 0,
    openElapsedMs: 0,
    dragFrameMs: [],
    dragMedianFrameMs: 0,
    dragWorstFrameMs: 0,
    dragFps: 0,
    dragLod: [],
    cullProbe: "",
    renderedViewport: null,
    interactionOriginTransformStable: false,
    dragAfterRefactor: [],
  };
  try {
    const body = document.body;
    const text = body ? (body.innerText || "") : "";
    report.title = document.title;
    report.textLength = text.length;
    report.svgCount = document.querySelectorAll("svg").length;
    report.nodeCount = document.querySelectorAll(".node").length;
    report.buttonLabels = Array.from(document.querySelectorAll("button"))
      .map((b) => (b.textContent || "").trim())
      .filter(Boolean);
    report.ipcAvailable = typeof window.__TAURI_INTERNALS__ !== "undefined";
    report.textExcerpt = text.slice(0, 400);

    // ---- 浏览器原语探测 ----
    report.primitives.resizeObserver = typeof ResizeObserver !== "undefined";
    report.primitives.devicePixelRatio = window.devicePixelRatio || 0;
    const svg = document.querySelector("svg");
    if (svg) report.primitives.screenCtm = svg.getScreenCTM() !== null;
    // 造一个离屏但已渲染的 <text>，量真实 bbox —— 14x8 说明字体没生效。
    const probe = document.createElementNS("http://www.w3.org/2000/svg", "text");
    probe.textContent = "Hamburgefonstiv 123";
    probe.setAttribute("x", "0");
    probe.setAttribute("y", "0");
    probe.style.fontFamily = "sans-serif";
    probe.style.fontSize = "12px";
    const holder = svg || body;
    if (holder) {
      holder.appendChild(probe);
      try { report.primitives.textBboxWidth = probe.getBBox().width; } catch (e) {}
      probe.remove();
    }
    try { await document.fonts.ready; report.primitives.fontsReady = true; } catch (e) {}
    stage("fonts-ready");

    // ---- 真实 IPC 往返：让 Rust 解析一个真实模型 ----
    stage("before-model");
    const modelPath = window.__LOOM_SELFCHECK_MODEL__;
    if (modelPath) {
      try {
        const view = await window.__TAURI_INTERNALS__.invoke("open_model", { path: modelPath });
        report.ipcNodeCount = view?.nodes?.length ?? null;
        report.ipcError = view && view.nodes ? null : "no nodes field";
        report.ipcViewBytes = new TextEncoder().encode(JSON.stringify(view)).byteLength;
        const node = view?.nodes?.find((node) => node.kind === "operator");
        if (node) {
          const detail = await window.__TAURI_INTERNALS__.invoke("node_detail", { session: view.session, side: "left", id: node.id });
          report.ipcDetailOk = detail?.name === node.detail.name && detail?.op_type === node.detail.op_type && Array.isArray(detail?.inputs);
        }
      } catch (error) {
        report.ipcError = String(error && error.message ? error.message : error);
      }

      // ---- 走一遍完整 UI 链路：注入路径 → App 加载 → 渲染器画图 ----
      // 这一段是"真实窗口里图能不能画出来"的最终证据：headless 验证覆盖不到
      // WebKit 的字体度量与 SVG 标记作用域。
      try {
        if (typeof window.__loomSelfCheckLoad === "function") {
          // 打开耗时拆成两段，因为合成一个数字会骗人：
          //  - `openIpcMs`：Rust 解析 + IPC 往返，`loadSingle()` resolve 的时刻；
          //  - `openGraphVisibleMs`：从点击到第一个节点真的被画进 DOM，
          //    用 rAF 轮询 `.node-item` 得到，这才是用户感知的"打开"。
          // 旧写法把「加载完再硬等 2500ms」记成 openElapsedMs，于是实测值恒为
          // 2522ms —— 那个数字测的是探针自己的 sleep，不是产品。
          const openStarted = performance.now();
          await window.__loomSelfCheckLoad(modelPath);
          stage("load-resolved");
          report.openIpcMs = performance.now() - openStarted;
          // "画出来了"的判据不能只是 `.node-item` 存在：`build()` 一跑完节点就进了
          // DOM，但直到 `update()` 之前它们都是 `opacity: 0`；而 `update()` 结束后
          // 渲染器会把 spans 发布到 `window.__loomPerf`。所以两个条件一起等，
          // 得到的才是"用户第一次看见图"的时刻。
          const visibleSince = performance.now();
          const graphPainted = () =>
            document.querySelectorAll(".node-item").length > 0 &&
            document.querySelector(".netron-canvas") !== null &&
            !!window.__loomPerf;
          while (performance.now() - visibleSince < 30000 && !graphPainted()) {
            await nextFrame();
          }
          stage("graph-painted");
          report.openGraphVisibleMs = performance.now() - openStarted;
          // 再给两帧让 opening view（`prepare()`）落到滚动位置上，然后才取视口
          // 读数 —— 否则读到的还是 `scrollTop = 0` 的中间态。
          await nextFrame();
          await nextFrame();
          report.openElapsedMs = performance.now() - openStarted;
          // 前端 `perf.ts` 把各阶段耗时发布在 window.__loomPerf 上。
          const perf = window.__loomPerf;
          if (perf && Array.isArray(perf.spans)) {
            report.graphEffectRuns = window.__loomGraphEffectRuns ?? 0;
            report.perfSpans = perf.spans.map((span) => ({
              name: span.name,
              ms: span.ms,
              meta: span.meta ?? null,
              epoch: span.epoch ?? null,
            }));
            report.perfTotalMs = perf.total || 0;
          }
          report.renderedSvgCount = document.querySelectorAll("svg").length;
          report.renderedNodeCount = document.querySelectorAll(".node-item").length;
          report.renderedEdgeCount = document.querySelectorAll(".edge-path").length;
          report.renderedTextLength = (document.body.innerText || "").length;
          report.renderedTextExcerpt = (document.body.innerText || "").slice(0, 500);
          // 主图宿主是 `.netron-graph`；它内部才是 grapher 造的 <svg>。
          // 直接取 `document.querySelector("svg")` 会撞上图标 svg（16px 那个）。
          const host = document.querySelector(".netron-graph");
          const hostRect = host ? host.getBoundingClientRect() : null;
          report.renderedSvgWidth = hostRect ? Math.round(hostRect.width) : 0;
          report.renderedSvgHeight = hostRect ? Math.round(hostRect.height) : 0;
          const graphSvg = host ? host.querySelector("svg") : null;
          report.renderedGraphSvgCount = host ? host.querySelectorAll("svg").length : 0;
          const rootG = graphSvg ? graphSvg.querySelector("g") : null;
          report.renderedTransform = rootG ? rootG.getAttribute("transform") : null;

          // ---- 视口读数 ----
          // 重构后视口不再是根 <g> 的 transform（那是常量平移），而是
          // 「滚动偏移 + canvas 的 CSS 尺寸」。这三个值就是用户实际看到的东西：
          // canvasWidth / hostScrollLeft 共同决定水平位置，canvasHeight /
          // hostScrollTop 共同决定垂直位置，scale = canvasWidth / naturalWidth。
          const canvasEl = host ? host.querySelector(".netron-canvas") : null;
          const readViewport = () => {
            if (!host || !canvasEl) return null;
            const width = Number.parseFloat(canvasEl.style.width) || 0;
            const height = Number.parseFloat(canvasEl.style.height) || 0;
            const viewBox = graphSvg ? (graphSvg.getAttribute("viewBox") || "") : "";
            // viewBox 的宽高 = 内容的自然尺寸；两者之比就是当前缩放。
            const parts = viewBox.split(/\s+/).map(Number);
            const naturalWidth = parts.length === 4 && parts[2] > 0 ? parts[2] : 0;
            const scrollHeight = host.scrollHeight || 0;
            const clientHeight = host.clientHeight || 0;
            return {
              scale: naturalWidth > 0 ? width / naturalWidth : 0,
              canvasWidth: Math.round(width),
              canvasHeight: Math.round(height),
              scrollLeft: Math.round(host.scrollLeft),
              scrollTop: Math.round(host.scrollTop),
              scrollableX: host.scrollWidth > host.clientWidth,
              scrollableY: scrollHeight > clientHeight,
              clientWidth: host.clientWidth || 0,
              clientHeight,
            };
          };
          report.renderedViewport = readViewport();

          // ---- 交互探针 ----
          // 合成的 WheelEvent/PointerEvent 走的是和真实输入完全相同的监听器路径
          // （同一个 <svg>、同一套 capture 语义），所以能证明接线正确；它们不能
          // 证明的是 WebKit 的触摸/惯性行为，那需要真人手。
          if (graphSvg && rootG) {
            const rect = host.getBoundingClientRect();
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            const before = readViewport();
            report.interactionTransformBefore = rootG.getAttribute("transform");
            const originTransformBefore = report.interactionTransformBefore;

            // 普通滚轮 = 滚动，不是缩放。先证明这一点：不按修饰键派发一次，
            // 缩放必须纹丝不动（滚动的实际位移由 WebKit 完成，合成事件不会真的
            // 滚动，所以这里只验证"没有被当成缩放"）。
            graphSvg.dispatchEvent(
              new WheelEvent("wheel", {
                deltaY: -240,
                deltaMode: 0,
                clientX: cx,
                clientY: cy,
                bubbles: true,
                cancelable: true,
              }),
            );
            const afterPlainWheel = readViewport();
            report.interactionPlainWheelDoesNotZoom = Boolean(
              before && afterPlainWheel && afterPlainWheel.canvasWidth === before.canvasWidth,
            );

            // Ctrl+滚轮放大：deltaY < 0
            graphSvg.dispatchEvent(
              new WheelEvent("wheel", {
                deltaY: -240,
                deltaMode: 0,
                clientX: cx,
                clientY: cy,
                bubbles: true,
                cancelable: true,
                ctrlKey: true,
              }),
            );
            const afterWheel = readViewport();
            report.interactionTransformAfterWheel = rootG.getAttribute("transform");
            // 证据：canvas 的 CSS 尺寸变了（= 缩放变了），而根 <g> 的 transform
            // 必须保持不变 —— 那正是这次重构要证明的事实。
            report.interactionScaleChanged = Boolean(
              before && afterWheel && Math.abs(afterWheel.canvasWidth - before.canvasWidth) > 0,
            );
            // 按住左键拖动 120px
            const pointer = (type, x, y) => {
              const event = new MouseEvent(type, {
                clientX: x,
                clientY: y,
                bubbles: true,
                cancelable: true,
                button: 0,
                buttons: type === "pointerup" ? 0 : 1,
              });
              Object.defineProperty(event, "pointerId", { value: 1 });
              graphSvg.dispatchEvent(event);
            };
            pointer("pointerdown", cx, cy);
            pointer("pointermove", cx + 60, cy + 40);
            pointer("pointermove", cx + 120, cy + 80);
            pointer("pointerup", cx + 120, cy + 80);
            const latestOriginTransform = rootG.getAttribute("transform");
            report.interactionOriginTransformStable = Boolean(
              latestOriginTransform === originTransformBefore,
            );
            const afterDrag = readViewport();
            report.interactionTransformAfterDrag = rootG.getAttribute("transform");
            // 平移的判据是滚动偏移变了（根 <g> 的 transform 常量不动）。
            report.interactionPanned = Boolean(
              afterWheel && afterDrag &&
                (Math.abs(afterDrag.scrollLeft - afterWheel.scrollLeft) > 1 ||
                  Math.abs(afterDrag.scrollTop - afterWheel.scrollTop) > 1),
            );

            // ---- 帧率探针：连续拖动 40 帧，量逐帧间隔 ----
            // 单次 pointermove 只证明"能平移"，证明不了"平得流畅"。大图卡顿的
            // 本质是每帧重新栅格化整棵 SVG 树，只有连续派发才能量出帧间隔。
            //
            // 同时做 LOD 归因实验：依次隐藏边/节点/文本再量，才能知道是哪个
            // 图层在吃帧时间 —— 只报一个总帧率无法指导优化。
            const measureDrag = async (label) => {
              pointer("pointerdown", cx, cy);
              try {
                return await measureFrames(label, n => pointer("pointermove", cx + n * 4, cy + n * 2));
              } finally {
                pointer("pointerup", cx + 164, cy + 82);
              }
            };
            const lod = [];
            const afterRefactor = [];
            afterRefactor.push(await measureDrag("重构后:原生滚动"));

            lod.push(await measureDrag("原生滚动对照"));
            const tryCss = async (label, css) => {
              const style = document.createElement("style");
              style.textContent = css;
              document.head.appendChild(style);
              try {
                graphSvg.getBoundingClientRect();
                return await measureDrag(label);
              } finally {
                style.remove();
                graphSvg.getBoundingClientRect();
              }
            };
            const hideEdges = ".netron-graph svg :is(g.edge-paths, g.edge-paths-hit-test, g.edge-labels) { display: none; }";
            lod.push(await tryCss("隐藏边", hideEdges));
            lod.push(await tryCss("隐藏边+文本", hideEdges + ".netron-graph svg g.nodes text { display: none; }"));
            lod.push(await measureDrag("恢复后"));

            lod.push(await tryCss(
              "A:will-change",
              ".netron-graph svg { will-change: transform; contain: strict; }",
            ));
            lod.push(await tryCss(
              "B:text-opt",
              ".netron-graph svg text { text-rendering: optimizeSpeed; }",
            ));
            lod.push(await tryCss(
              "C:只藏边文本",
              ".netron-graph svg g.edge-labels { display: none; }",
            ));

            // 候选 D：视口裁剪 —— 把图坐标系里明显在视口外的节点整组
            // `display:none`，让它们的文本不参与重绘。若这条能把帧率拉上去，
            // 说明「只留可见文本」是可行的修复方向（隐藏**全部**文本虽快但
            // 不可接受）。
            const cullOutside = (marginScreens = 1) => {
              const rect = host.getBoundingClientRect();
              const hidden = [];
              // 用真实 DOM 几何判断可见性，不碰 grapher 内部状态：
              // 每个节点的屏幕 bbox 是权威结果（含实际排版）。
              for (const el of graphSvg.querySelectorAll("g.node")) {
                const r = el.getBoundingClientRect();
                const ok =
                  r.right >= rect.left - rect.width * marginScreens &&
                  r.left <= rect.right + rect.width * marginScreens &&
                  r.bottom >= rect.top - rect.height * marginScreens &&
                  r.top <= rect.bottom + rect.height * marginScreens;
                if (!ok) {
                  el.setAttribute("display", "none");
                  hidden.push(el);
                }
              }
              return () => {
                for (const el of hidden) el.removeAttribute("display");
              };
            };
            {
              const restore = cullOutside(1);
              graphSvg.getBoundingClientRect();
              lod.push(await measureDrag("D:视口裁剪"));
              restore();
              graphSvg.getBoundingClientRect();
            }

            // 候选 E：把平移从「SVG 内部 <g> 的 transform 属性」换成
            // 「<svg> 元素自身的 CSS transform」。前者改一次属性就会让
            // WebKit 重排整棵含 <text> 的子树；后者只是移动已光栅化的
            // 合成层，内容不重绘。这里只测帧率，不改根 g 的 transform，
            // 所以画面会平移出去 —— 纯对照实验。
            const measureCssPan = async (label) => {
              const savedTransform = graphSvg.style.transform;
              try {
                return await measureFrames(label, n => {
                  graphSvg.style.transform = `translate(${n * 4}px, ${n * 2}px)`;
                });
              } finally {
                graphSvg.style.transform = savedTransform;
                graphSvg.getBoundingClientRect();
              }
            };
            lod.push(await measureCssPan("E:svg取CSS平移"));

            // 候选 F：真正可行的形态 —— svg 自身取 CSS transform 做「相机」，
            // 并设 overflow:visible 让它不被自身的视口裁掉。验证两点：
            // (1) 帧率是否保持（合成层平移）；(2) 视口外的节点是否真的没被裁。
            {
              const savedOverflow = graphSvg.style.overflow;
              const savedTransform = graphSvg.style.transform;
              const savedOrigin = graphSvg.style.transformOrigin;
              graphSvg.style.overflow = "visible";
              graphSvg.style.transformOrigin = "0 0";
              graphSvg.getBoundingClientRect();

              // 裁切检查：拿最后一个节点，它大概率在视口外。平移不改变裁切，
              // 所以直接看它在视口外的中心点能否命中自己。
              const nodes = graphSvg.querySelectorAll("g.node");
              let unclipped = null;
              if (nodes.length) {
                const far = nodes[nodes.length - 1];
                const r = far.getBoundingClientRect();
                const hostRect = host.getBoundingClientRect();
                const cx = r.left + r.width / 2;
                const cy = r.top + r.height / 2;
                const outside =
                  cx < hostRect.left || cx > hostRect.right ||
                  cy < hostRect.top || cy > hostRect.bottom;
                const hit = outside ? document.elementFromPoint(cx, cy) : null;
                unclipped = outside ? Boolean(hit && far.contains(hit)) : "in-view";
              }

              const panFrames = await measureCssPan("F:overflow可见+CSS平移");
              graphSvg.style.transform = savedTransform;
              graphSvg.style.overflow = savedOverflow;
              graphSvg.style.transformOrigin = savedOrigin;
              graphSvg.getBoundingClientRect();
              report.cullProbe = String(unclipped);
              lod.push(panFrames);
            }

            // 实验都动过 DOM（display/transform），量完再恢复一次，然后重测当前
            // 形态 —— 这样最终帧率不受实验残留影响。
            graphSvg.getBoundingClientRect();
            afterRefactor.push(await measureDrag("重构后:恢复再测"));

            const baseline = afterRefactor[afterRefactor.length - 1];
            report.dragFrameMs = afterRefactor.map((x) => x.medianMs);
            report.dragMedianFrameMs = baseline.medianMs;
            report.dragWorstFrameMs = baseline.worstMs;
            report.dragFps = baseline.fps;
            report.dragAfterRefactor = afterRefactor;
            report.dragLod = lod;
          }
        } else {
          report.renderedNodeCount = -2; // 钩子没装上
        }
      } catch (error) {
        report.renderedError = String(error && error.message ? error.message : error);
      }
    }

    // ---- diff 双视图：验证两侧共享布局（这是 loom 的核心功能）----
    stage("before-diff");
    const leftModel = window.__LOOM_SELFCHECK_DIFF_LEFT__;
    const rightModel = window.__LOOM_SELFCHECK_DIFF_RIGHT__;
    if (leftModel && rightModel) {
      try {
        if (typeof window.__loomSelfCheckDiff === "function") {
          const start = performance.now();
          await window.__loomSelfCheckDiff(leftModel, rightModel);
          report.diffIpcMs = performance.now() - start;
          while (performance.now() - start < 30000 && document.querySelectorAll('.netron-graph[data-graph-ready="true"]').length < 2) {
            await nextFrame();
          }
          if (document.querySelectorAll('.netron-graph[data-graph-ready="true"]').length !== 2) throw new Error("diff graphs did not become ready");
          report.diffVisibleMs = performance.now() - start;
          const hosts = Array.from(document.querySelectorAll(".netron-graph"));
          report.diffPaneCount = hosts.length;
          // 视口是「滚动偏移 + canvas CSS 尺寸」，所以"两侧视图一致"的判据是
          // 这两组值都相同（同一份坐标 → 同一个 content box → 同一个缩放与偏移）。
          // 根 <g> 的 transform 现在只是内容边距的常量平移，两侧本来就该相同，
          // 但它已经不携带任何视口信息，不能单独作为证据。
          const snapshots = hosts.map((h) => {
            const g = h.querySelector("svg g");
            const canvas = h.querySelector(".netron-canvas");
            const svg = h.querySelector("svg");
            const viewBox = svg ? (svg.getAttribute("viewBox") || "").split(/\s+/).map(Number) : [];
            const width = canvas ? Number.parseFloat(canvas.style.width) || 0 : 0;
            const natural = viewBox.length === 4 && viewBox[2] > 0 ? viewBox[2] : 0;
            return {
              origin: g ? g.getAttribute("transform") : null,
              scale: natural > 0 ? Math.round((width / natural) * 1e6) / 1e6 : 0,
              canvasWidth: Math.round(width),
              scrollLeft: Math.round(h.scrollLeft),
              scrollTop: Math.round(h.scrollTop),
            };
          });
          report.diffPaneViewports = snapshots;
          report.diffPaneTransforms = snapshots.map((s) => s.origin);
          // 两侧视口完全相同 = 共享布局真的生效（同一份坐标 + 同一边界盒）。
          report.diffSharedTransform =
            snapshots.length === 2 &&
            snapshots[0].scale > 0 &&
            snapshots[0].scale === snapshots[1].scale &&
            snapshots[0].canvasWidth === snapshots[1].canvasWidth &&
            snapshots[0].scrollLeft === snapshots[1].scrollLeft &&
            snapshots[0].scrollTop === snapshots[1].scrollTop;
          report.diffNodeCounts = hosts.map((h) => h.querySelectorAll(".node-item").length);
          report.diffStatusCounts = {
            added: document.querySelectorAll(".netron-graph .diff-added").length,
            removed: document.querySelectorAll(".netron-graph .diff-removed").length,
            changed: document.querySelectorAll(".netron-graph .diff-changed").length,
          };
          // 验证真实 WebKit 的异步 scroll 事件。先左带右，再由右侧回到起点。
          if (hosts.length === 2) {
            const [left, right] = hosts;
            const start = left.scrollTop;
            const limit = Math.min(...hosts.map(h => h.scrollHeight - h.clientHeight));
            const target = start + 200 <= limit ? start + 200 : 0;
            const settle = async () => { await nextFrame(); await nextFrame(); };
            if (Math.abs(target - start) > 1) {
              left.scrollTop = target;
              await settle();
              if (Math.abs(right.scrollTop - target) > 1) throw new Error("diff scroll left to right failed");
              right.scrollTop = start;
              await settle();
              if (Math.abs(left.scrollTop - start) > 1) throw new Error("diff scroll right to left failed");
            }
          }
          report.diffTextExcerpt = (document.body.innerText || "").slice(0, 700);
        } else {
          report.diffPaneCount = -2;
        }
      } catch (error) {
        report.diffError = String(error && error.message ? error.message : error);
      }
    }
  } catch (error) {
    report.title = "ERROR: " + String(error);
  }
  try {
    stage("reporting");
    await window.__TAURI_INTERNALS__.invoke("selfcheck_report", { report });
    stage("report-delivered");
  } catch (error) {
    /* 无路可退，交给 stderr */
    console.error("selfcheck report failed", error);
  }
})();
