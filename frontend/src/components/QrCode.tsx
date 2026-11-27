import QRCode from "qrcode";
import { useEffect, useState } from "react";

/** Desenha um QR Code a partir de um texto (código do ingresso ou Pix copia e cola). */
export function QrCode({ value, size = 220, label }: { value: string; size?: number; label: string }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    QRCode.toDataURL(value, { width: size * 2, margin: 1, errorCorrectionLevel: "M" })
      .then((url) => alive && setSrc(url))
      .catch(() => alive && setSrc(null));
    return () => {
      alive = false;
    };
  }, [value, size]);

  if (!src) return <div style={{ width: size, height: size }} className="animate-pulse rounded-lg bg-zinc-100" />;
  return <img src={src} width={size} height={size} alt={label} className="rounded-lg bg-white" />;
}
