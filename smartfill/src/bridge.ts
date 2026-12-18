// Injected into world: "MAIN" so SmartFill can reset React value trackers
// and interact cleanly with page-owned math/editor instances without leaking secrets.
(() => {
  const g = window as unknown as Record<string, unknown>;
  if (g.__sfBridgeInstalled) return;
  g.__sfBridgeInstalled = true;

  const EVENT_NAME = '__sf_bridge_req__';
  const RES_ATTR = 'data-sf-bridge-res';

  function findMarked(root: Document | ShadowRoot, token: string): Element | null {
    const direct = root.querySelector(`[data-sf-target="${CSS.escape(token)}"]`);
    if (direct) return direct;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node: Node | null;
    while ((node = w.nextNode())) {
      const el = node as Element;
      if (el.shadowRoot) {
        const hit = findMarked(el.shadowRoot, token);
        if (hit) return hit;
      }
    }
    return null;
  }

  function findMathApi(el: Element): {
    read: () => string | null;
    write: (v: string) => boolean;
  } | null {
    const anyEl = el as unknown as Record<string, unknown>;
    // 1. MathLive (<math-field>) or custom widget exposing setValue/getValue
    if (typeof anyEl.setValue === 'function') {
      return {
        read: () =>
          typeof anyEl.getValue === 'function'
            ? String(anyEl.getValue())
            : String(anyEl.value ?? ''),
        write: (v) => {
          (anyEl.setValue as (val: string) => void)(v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        },
      };
    }

    // 2. Custom test/mock math API or stored controller reference
    const ctrl = (anyEl.__mockMQ ?? anyEl.__mathquill) as
      | { latex?: (v?: string) => string; setValue?: (v: string) => void; getValue?: () => string }
      | undefined;
    if (ctrl) {
      return {
        read: () => (ctrl.getValue ? String(ctrl.getValue()) : String(ctrl.latex?.() ?? '')),
        write: (v) => {
          if (ctrl.setValue) ctrl.setValue(v);
          else if (ctrl.latex) ctrl.latex(v);
          return true;
        },
      };
    }

    // 3. Real MathQuill v0.10+ only if element is already a MathQuill node
    const isMq =
      el.classList.contains('mq-editable-field') ||
      el.classList.contains('mathquill-editable') ||
      el.hasAttribute('mathquill-block-id');
    const mqGlobal = g.MathQuill as
      | { getInterface?: (v: number) => { MathField?: (n: Element) => { latex: (v?: string) => string } } }
      | undefined;
    if (isMq && mqGlobal?.getInterface) {
      try {
        const mf = mqGlobal.getInterface(2).MathField?.(el);
        if (mf) {
          return {
            read: () => String(mf.latex() ?? ''),
            write: (v) => {
              mf.latex(v);
              return true;
            },
          };
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  document.addEventListener(EVENT_NAME, (evt) => {
    const detail = (evt as CustomEvent<{ token?: string; action?: string; value?: string }>).detail;
    if (!detail?.token || !detail.action) return;

    let out: Record<string, unknown> = { ok: false };
    try {
      const pathHit = evt.composedPath?.()[0];
      const target =
        pathHit instanceof Element && pathHit !== document.documentElement
          ? pathHit
          : findMarked(document, detail.token);
      if (target) {
        if (detail.action === 'reactReset') {
          const tracker = (target as unknown as { _valueTracker?: { setValue: (v: string) => void } })
            ._valueTracker;
          if (tracker?.setValue) {
            // Force React to see a state delta even when setting empty string
            tracker.setValue(detail.value === '' ? '__sf_reset__' : '');
            out = { ok: true, reset: true };
          } else {
            out = { ok: true, reset: false };
          }
        } else if (detail.action === 'mathWrite') {
          const api = findMathApi(target);
          if (api) {
            const wrote = api.write(detail.value ?? '');
            out = { ok: wrote, handled: true, value: api.read() ?? '' };
          } else {
            out = { ok: true, handled: false };
          }
        } else if (detail.action === 'mathRead') {
          const api = findMathApi(target);
          if (api) {
            out = { ok: true, handled: true, value: api.read() ?? '' };
          } else {
            out = { ok: true, handled: false };
          }
        }
      }
    } catch (err) {
      out = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    document.documentElement.setAttribute(RES_ATTR, JSON.stringify(out));
  });
})();
