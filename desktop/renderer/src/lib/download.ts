/** 让浏览器（Electron）把文本存成文件（会弹出另存为） */
export function download(name: string, text: string | Uint8Array, mime = "text/plain"): void {
  const url = URL.createObjectURL(new Blob([text as BlobPart], { type: typeof text === "string" ? `${mime};charset=utf-8` : mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
