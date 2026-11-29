const endpoint = process.env.DEDMEM_BROWSER_DEBUG_ENDPOINT || "http://127.0.0.1:9222";

async function waitForDebugger() {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      const response = await fetch(`${endpoint}/json/list`);
      if (response.ok) return response.json();
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Browser debugging endpoint did not start");
}

async function run() {
  const pages = await waitForDebugger();
  const page = pages.find((item) => item.type === "page");
  if (!page) throw new Error("No browser page found");

  const socket = new WebSocket(page.webSocketDebuggerUrl);
  const pending = new Map();
  let nextId = 0;

  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id || !pending.has(message.id)) return;
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(message.error.message));
    else resolve(message.result);
  };

  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });

  function command(method, params = {}) {
    const id = ++nextId;
    socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  }

  async function evaluate(expression) {
    const result = await command("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text);
    }
    return result.result.value;
  }

  await command("Runtime.enable");
  await evaluate("new Promise(resolve => document.readyState === 'complete' ? resolve() : addEventListener('load', resolve, { once: true }))");
  await new Promise((resolve) => setTimeout(resolve, 500));

  const initial = await evaluate(`(() => {
    const cards = [...document.querySelectorAll('.image-placeholder')];
    const photos = [...document.querySelectorAll('.memory-photo')];
    return {
      title: document.title,
      cards: cards.length,
      photos: photos.length,
      objectFits: [...new Set(photos.map(photo => getComputedStyle(photo).objectFit))],
      imageSources: photos.map(photo => photo.currentSrc || photo.src),
      dimensionsPresent: cards.every(card => card.dataset.pswpWidth && card.dataset.pswpHeight),
      moduleLoaded: typeof document.querySelector('.image-placeholder').onclick !== 'function',
    };
  })()`);

  await evaluate("document.querySelector('.image-placeholder').focus(); document.querySelector('.image-placeholder').click()");
  await evaluate(`new Promise(resolve => {
    const started = performance.now();
    const check = () => {
      const image = document.querySelector('.pswp__item--active .pswp__img');
      if ((image?.complete && image.naturalWidth > 0) || performance.now() - started > 5000) {
        resolve();
      } else {
        requestAnimationFrame(check);
      }
    };
    check();
  })`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const opened = await evaluate(`(() => ({
    open: Boolean(document.querySelector('.pswp--open')),
    counter: document.querySelector('.pswp__counter')?.textContent?.trim(),
    imageLoaded: Boolean(document.querySelector('.pswp__item--active .pswp__img')?.complete),
    images: [...document.querySelectorAll('.pswp__img')].map(image => ({
      complete: image.complete,
      naturalWidth: image.naturalWidth,
      src: image.currentSrc || image.src,
      active: Boolean(image.closest('.pswp__item--active')),
    })),
    closeButton: Boolean(document.querySelector('.pswp__button--close')),
    nextButton: Boolean(document.querySelector('.pswp__button--arrow--next')),
    background: document.querySelector('.pswp')
      ? getComputedStyle(document.querySelector('.pswp')).getPropertyValue('--pswp-bg').trim()
      : null,
  }))()`);

  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight" });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight" });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const navigated = await evaluate("document.querySelector('.pswp__counter')?.textContent?.trim()");

  await command("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape" });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape" });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const closed = await evaluate(`(() => ({
    open: Boolean(document.querySelector('.pswp--open')),
    focusReturned: document.activeElement?.classList?.contains('image-placeholder') ?? false,
  }))()`);

  console.log(JSON.stringify({ initial, opened, navigated, closed }, null, 2));
  socket.close();
}

run().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
