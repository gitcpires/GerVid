// GerVid - trap MAIN/document_start para a aba do Flow.
// Captura o execute ORIGINAL do reCAPTCHA Enterprise antes que a página o substitua.
// Adaptado do protocolo local já validado para o Flow; namespace próprio do GerVid.
(() => {
  const protocol = 'gervid-flow-trap-v1';
  if (window.__gervidFlowTrapV1) {
    if (window.__gervidFlowTrapV1.protocol !== protocol) throw new Error('TRAP_FLOW_INCOMPATIVEL');
    return;
  }

  const define = Object.defineProperty;
  const rc = { protocol, installed: true, exec: null, wrapped: false, reassigned: 0, error: '' };
  define(window, '__gervidFlowTrapV1', { value: rc, configurable: true, enumerable: false });

  const watched = new WeakMap();
  const firsts = new WeakMap();
  let activeEnterprise;
  const HIJACK = 'extension_hijack_detected';

  const notify = (observe, value) => {
    try { observe(value); } catch { rc.error = 'RECAPTCHA_OBSERVACAO_FALHOU'; }
  };

  function compose(target, key, descriptor, observe) {
    if (!descriptor.configurable) {
      rc.error = 'RECAPTCHA_ACESSOR_NAO_CONFIGURAVEL';
      return define(target, key, descriptor);
    }
    let value = descriptor.value;
    const accessor = 'get' in descriptor || 'set' in descriptor;
    const read = accessor
      ? function () { return descriptor.get?.call(this); }
      : function () { return value; };
    const write = accessor
      ? descriptor.set
      : descriptor.writable
        ? function (v) { value = v; }
        : undefined;

    const result = define(target, key, {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      get: read,
      ...(write ? {
        set(v) {
          write.call(this, v);
          notify(observe, read.call(this));
        }
      } : {})
    });
    notify(observe, read.call(target));
    return result;
  }

  function watch(target, key, observe) {
    let keys = watched.get(target);
    if (!keys) {
      keys = new Map();
      watched.set(target, keys);
    }
    if (keys.has(key)) {
      notify(observe, target[key]);
      return;
    }
    keys.set(key, observe);
    const descriptor = Object.getOwnPropertyDescriptor(target, key) || {
      value: target[key],
      configurable: true,
      enumerable: true,
      writable: true
    };
    compose(target, key, descriptor, observe);
  }

  define(Object, 'defineProperty', {
    value: function defineProperty(target, key, descriptor) {
      const observe = watched.get(target)?.get(key);
      return observe ? compose(target, key, descriptor, observe) : define(target, key, descriptor);
    }
  });

  function trapExec(ent) {
    activeEnterprise = ent;
    rc.exec = null;
    if (!ent || typeof ent !== 'object') return;
    watch(ent, 'execute', (value) => {
      if (typeof value !== 'function') return;
      let first = firsts.get(ent);
      if (!first) {
        if (Function.prototype.toString.call(value).includes(HIJACK)) {
          rc.error = 'RECAPTCHA_CAPTURA_TARDIA';
          return;
        }
        first = value;
        firsts.set(ent, first);
      } else if (value !== first) {
        rc.reassigned++;
        if (Function.prototype.toString.call(value).includes(HIJACK)) rc.wrapped = true;
      }
      if (ent === activeEnterprise) rc.exec = first.bind(ent);
    });
  }

  function trapG(g) {
    if (!g || typeof g !== 'object') {
      activeEnterprise = null;
      rc.exec = null;
      return;
    }
    watch(g, 'enterprise', trapExec);
  }

  watch(window, 'grecaptcha', trapG);
})();
