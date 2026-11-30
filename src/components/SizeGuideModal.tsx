import React, { useEffect } from 'react';
import { Ruler, X } from 'lucide-react';
import type { SizeGuideRow } from '../types/crescent';

const STANDARD_SIZE_LABELS = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];

interface SizeGuideModalProps {
  open: boolean;
  productName: string;
  sizeGuide?: SizeGuideRow[];
  onClose: () => void;
}

function formatMeasurementCell(value: string): string {
  const clean = value.trim();
  if (!clean) return '—';
  return /cm$/i.test(clean) ? clean : `${clean} cm`;
}

export const SizeGuideModal: React.FC<SizeGuideModalProps> = ({
  open,
  productName,
  sizeGuide,
  onClose,
}) => {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  const configuredRows = Array.isArray(sizeGuide) ? sizeGuide.filter((r) => r.size.trim()) : [];
  const hasAnyMeasurements = configuredRows.some(
    (r) => r.chest.trim() || r.length.trim() || r.shoulder.trim() || r.sleeve.trim()
  );

  const displayRows: SizeGuideRow[] =
    configuredRows.length > 0
      ? configuredRows
      : STANDARD_SIZE_LABELS.map((size) => ({
          size,
          chest: '',
          length: '',
          shoulder: '',
          sleeve: '',
        }));

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-3 sm:p-6 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label={`Size Guide for ${productName}`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl border border-white/25 bg-[#050505] text-white shadow-[0_24px_80px_rgba(0,0,0,0.85)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-white/15 px-4 py-4 sm:px-6">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 text-[11px] font-semibold tracking-[0.2em] uppercase text-white">
              <Ruler className="h-3.5 w-3.5 text-white" />
              <span>SIZE GUIDE</span>
            </div>
            <h2 className="truncate font-display text-xl sm:text-2xl text-white">{productName}</h2>
            <p className="font-mono text-[10px] tracking-[0.16em] uppercase text-[#BDBDBD]">
              Garment Measurements · Centimeters (CM)
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close size guide"
            className="flex h-10 w-10 shrink-0 items-center justify-center border border-white/25 bg-black text-white transition-colors hover:border-white hover:bg-white hover:text-black"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Responsive Measurement Table */}
        <div className="p-4 sm:p-6 space-y-4">
          <div className="overflow-x-auto border border-white/15 bg-black">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-white/20 bg-[#0C0C0E] font-mono text-[10px] sm:text-[11px] font-semibold tracking-[0.14em] uppercase text-white">
                  <th className="px-2.5 py-3 sm:px-4">Size</th>
                  <th className="px-2 py-3 sm:px-4 text-right">Chest</th>
                  <th className="px-2 py-3 sm:px-4 text-right">Length</th>
                  <th className="px-2 py-3 sm:px-4 text-right">Shoulder</th>
                  <th className="px-2.5 py-3 sm:px-4 text-right">Sleeve</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/10 font-mono text-[11px] sm:text-xs tabular-nums">
                {displayRows.map((row) => (
                  <tr key={row.size} className="hover:bg-white/[0.03]">
                    <td className="px-2.5 py-2.5 sm:px-4 sm:py-3 font-bold uppercase text-white">
                      {row.size}
                    </td>
                    <td className="px-2 py-2.5 sm:px-4 sm:py-3 text-right text-neutral-200 whitespace-nowrap">
                      {formatMeasurementCell(row.chest)}
                    </td>
                    <td className="px-2 py-2.5 sm:px-4 sm:py-3 text-right text-neutral-200 whitespace-nowrap">
                      {formatMeasurementCell(row.length)}
                    </td>
                    <td className="px-2 py-2.5 sm:px-4 sm:py-3 text-right text-neutral-200 whitespace-nowrap">
                      {formatMeasurementCell(row.shoulder)}
                    </td>
                    <td className="px-2.5 py-2.5 sm:px-4 sm:py-3 text-right text-neutral-200 whitespace-nowrap">
                      {formatMeasurementCell(row.sleeve)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {!hasAnyMeasurements ? (
            <p className="border border-white/15 bg-[#0A0A0D] px-3.5 py-2.5 text-[11px] leading-relaxed text-[#BDBDBD]">
              Exact garment measurements in centimeters (cm) have not been configured for this piece yet. Please
              contact CRESCENT before ordering if you need exact sizing guidance.
            </p>
          ) : (
            <p className="text-[11px] leading-relaxed text-[#BDBDBD]">
              All measurements are taken flat on the garment in centimeters (cm). Allow ±1–2 cm studio tolerance.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
