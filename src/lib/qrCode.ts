import qrcodeGen from "./vendor/qrcode-generator";

// biblioteca vendorizada sem tipos: superfície mínima usada aqui
const qrcode = qrcodeGen as unknown as (type: number, level: string) => {
  addData(text: string, mode: string): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
};

/** QR como SVG (gerado localmente; nada do código sai do navegador). */
export function qrSvg(text: string, cell = 5, margin = 4): string {
  for (let type = 4; type <= 12; type++) {
    try {
      const qr = qrcode(type, "M");
      qr.addData(text, "Byte");
      qr.make();
      const n = qr.getModuleCount();
      const size = (n + margin * 2) * cell;
      let path = "";
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (qr.isDark(r, c)) path += `M${(c + margin) * cell} ${(r + margin) * cell}h${cell}v${cell}h-${cell}z`;
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="100%" height="100%" role="img" aria-label="QR de pareamento"><rect width="${size}" height="${size}" fill="#fff"/><path d="${path}" fill="#0f172a"/></svg>`;
    } catch { /* texto não cabe neste tamanho: tenta o próximo */ }
  }
  return "";
}
