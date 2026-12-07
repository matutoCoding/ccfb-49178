/** 轻量 DOM 工具：元素创建、选择器、Toast、模态框、文件下载。 */

export function $(selector: string, root: ParentNode = document): HTMLElement {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`元素未找到: ${selector}`);
  return el as HTMLElement;
}

export function $all<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T[] {
  return Array.from(root.querySelectorAll<T>(selector));
}

/** 由 HTML 字符串创建元素（取第一个根节点） */
export function el<T extends HTMLElement = HTMLElement>(html: string): T {
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild as T;
}

export function esc(s: string | number | null | undefined): string {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  );
}

/* ---------------- Toast ---------------- */

let toastContainer: HTMLDivElement | null = null;

export function toast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void {
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.className = 'toast-container';
    document.body.appendChild(toastContainer);
  }
  const item = el<HTMLDivElement>(`<div class="toast toast-${kind}">${esc(message)}</div>`);
  toastContainer.appendChild(item);
  requestAnimationFrame(() => item.classList.add('toast-show'));
  window.setTimeout(() => {
    item.classList.remove('toast-show');
    window.setTimeout(() => item.remove(), 300);
  }, 3600);
}

/* ---------------- Modal ---------------- */

export interface ModalHandle {
  close: () => void;
  body: HTMLElement;
}

export function openModal(title: string, body: HTMLElement, opts: { wide?: boolean; onClose?: () => void } = {}): ModalHandle {
  const overlay = el<HTMLDivElement>(`<div class="modal-overlay"></div>`);
  const modal = el<HTMLDivElement>(
    `<div class="modal ${opts.wide ? 'modal-wide' : ''}" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h3>${esc(title)}</h3>
        <button class="icon-btn modal-close" aria-label="关闭">✕</button>
      </div>
      <div class="modal-body"></div>
    </div>`,
  );
  (modal.querySelector('.modal-body') as HTMLElement).appendChild(body);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  document.body.style.overflow = 'hidden';

  const close = () => {
    overlay.remove();
    document.body.style.overflow = '';
    opts.onClose?.();
  };
  modal.querySelector('.modal-close')!.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      close();
      document.removeEventListener('keydown', onKey);
    }
  };
  document.addEventListener('keydown', onKey);
  return { close, body: modal.querySelector('.modal-body') as HTMLElement };
}

/* ---------------- 下载 ---------------- */

export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** 读取文件为文本 */
export function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file, 'utf-8');
  });
}
