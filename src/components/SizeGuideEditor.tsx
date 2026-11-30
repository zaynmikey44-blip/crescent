import React from 'react';
import { AlertTriangle, Plus, Ruler, Trash2 } from 'lucide-react';
import type { SizeGuideRow } from '../types/crescent';

export const DEFAULT_SIZE_GUIDE_LABELS = ['XS', 'S', 'M', 'L', 'XL', 'XXL'];

export function createEmptySizeGuideTemplate(labels: string[] = DEFAULT_SIZE_GUIDE_LABELS): SizeGuideRow[] {
  const cleaned = labels.map((s) => s.trim()).filter(Boolean);
  const unique = Array.from(new Set(cleaned.length > 0 ? cleaned : DEFAULT_SIZE_GUIDE_LABELS));
  return unique.map((size) => ({
    size,
    chest: '',
    length: '',
    shoulder: '',
    sleeve: '',
  }));
}

interface SizeGuideEditorProps {
  rows: SizeGuideRow[];
  productSizesInput: string;
  published: boolean;
  onChange: (nextRows: SizeGuideRow[]) => void;
}

export const SizeGuideEditor: React.FC<SizeGuideEditorProps> = ({
  rows,
  productSizesInput,
  published,
  onChange,
}) => {
  const hasConfiguredMeasurements = rows.some(
    (r) =>
      r.size.trim() &&
      (r.chest.trim() || r.length.trim() || r.shoulder.trim() || r.sleeve.trim())
  );

  const handleFieldChange = (idx: number, field: keyof SizeGuideRow, value: string) => {
    const next = rows.map((row, i) => (i === idx ? { ...row, [field]: value } : row));
    onChange(next);
  };

  const handleAddRow = () => {
    if (rows.length >= 16) return;
    const existingUpper = new Set(rows.map((r) => r.size.trim().toUpperCase()));
    const nextSuggested =
      DEFAULT_SIZE_GUIDE_LABELS.find((label) => !existingUpper.has(label)) || '';
    onChange([
      ...rows,
      {
        size: nextSuggested,
        chest: '',
        length: '',
        shoulder: '',
        sleeve: '',
      },
    ]);
  };

  const handleRemoveRow = (idx: number) => {
    onChange(rows.filter((_, i) => i !== idx));
  };

  const handleSyncFromProductSizes = () => {
    const sizeLabels = productSizesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const targetLabels = sizeLabels.length > 0 ? sizeLabels : DEFAULT_SIZE_GUIDE_LABELS;
    const existingByUpper = new Map(rows.map((r) => [r.size.trim().toUpperCase(), r]));
    const next = Array.from(new Set(targetLabels)).map((label) => {
      const match = existingByUpper.get(label.toUpperCase());
      return (
        match || {
          size: label,
          chest: '',
          length: '',
          shoulder: '',
          sleeve: '',
        }
      );
    });
    onChange(next);
  };

  const handleLoadStandardSizes = () => {
    const existingByUpper = new Map(rows.map((r) => [r.size.trim().toUpperCase(), r]));
    const next = DEFAULT_SIZE_GUIDE_LABELS.map((label) => {
      const match = existingByUpper.get(label);
      return (
        match || {
          size: label,
          chest: '',
          length: '',
          shoulder: '',
          sleeve: '',
        }
      );
    });
    onChange(next);
  };

  return (
    <div className="border border-white/15 bg-black/80 p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-white/10 pb-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2 text-xs font-semibold tracking-[0.16em] uppercase text-[#D99A9D]">
            <Ruler className="h-3.5 w-3.5" />
            <span>Size Guide Measurements (cm)</span>
          </div>
          <p className="text-[11px] text-[#BDBDBD]">
            Configure actual garment measurements in centimeters (cm) for this product before publication.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleLoadStandardSizes}
            className="border border-white/20 px-2.5 py-1.5 text-[10px] tracking-[0.14em] uppercase text-neutral-300 hover:border-[#B85C62] hover:text-[#D99A9D]"
          >
            Load XS–XXL
          </button>
          <button
            type="button"
            onClick={handleSyncFromProductSizes}
            className="border border-white/20 px-2.5 py-1.5 text-[10px] tracking-[0.14em] uppercase text-neutral-300 hover:border-[#B85C62] hover:text-[#D99A9D]"
          >
            Sync Product Sizes
          </button>
          <button
            type="button"
            disabled={rows.length >= 16}
            onClick={handleAddRow}
            className="inline-flex items-center gap-1 border border-[#B85C62]/70 bg-[#57282D]/50 px-2.5 py-1.5 text-[10px] font-semibold tracking-[0.14em] uppercase text-[#D99A9D] hover:bg-[#873D43] hover:text-white disabled:opacity-40"
          >
            <Plus className="h-3 w-3" />
            <span>Add Size</span>
          </button>
        </div>
      </div>

      {!hasConfiguredMeasurements && (
        <div className="flex items-start gap-2.5 border border-[#B85C62]/55 bg-[#57282D]/35 px-3 py-2.5 text-[11px] text-[#D99A9D]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#CE777C]" />
          <span>
            {published
              ? 'This product is marked Published, but no size-guide measurements have been entered yet. Enter verified cm values below before publishing.'
              : 'Measurements are currently blank. Enter verified garment measurements in cm before publishing this piece.'}
          </span>
        </div>
      )}

      {rows.length === 0 ? (
        <p className="py-3 text-center text-xs text-neutral-500">
          No size-guide rows configured. Click &ldquo;Load XS–XXL&rdquo; or &ldquo;Add Size&rdquo; to enter measurements in cm.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[540px] text-left text-xs">
            <thead>
              <tr className="border-b border-white/10 font-mono text-[10px] tracking-[0.14em] uppercase text-neutral-400">
                <th className="py-2 pr-2">Size</th>
                <th className="py-2 px-2">Chest (cm)</th>
                <th className="py-2 px-2">Length (cm)</th>
                <th className="py-2 px-2">Shoulder (cm)</th>
                <th className="py-2 px-2">Sleeve (cm)</th>
                <th className="py-2 pl-2 text-right">Remove</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {rows.map((row, idx) => (
                <tr key={idx}>
                  <td className="py-2 pr-2">
                    <input
                      type="text"
                      maxLength={16}
                      value={row.size}
                      onChange={(e) => handleFieldChange(idx, 'size', e.target.value)}
                      placeholder="M"
                      aria-label={`Size label row ${idx + 1}`}
                      className="h-9 w-20 border border-white/20 bg-[#0A0A0A] px-2.5 font-mono text-xs uppercase text-white focus:border-[#B85C62] focus:outline-none"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      maxLength={24}
                      value={row.chest}
                      onChange={(e) => handleFieldChange(idx, 'chest', e.target.value)}
                      placeholder="—"
                      aria-label={`Chest cm for ${row.size || `row ${idx + 1}`}`}
                      className="h-9 w-full border border-white/20 bg-[#0A0A0A] px-2.5 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      maxLength={24}
                      value={row.length}
                      onChange={(e) => handleFieldChange(idx, 'length', e.target.value)}
                      placeholder="—"
                      aria-label={`Length cm for ${row.size || `row ${idx + 1}`}`}
                      className="h-9 w-full border border-white/20 bg-[#0A0A0A] px-2.5 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      maxLength={24}
                      value={row.shoulder}
                      onChange={(e) => handleFieldChange(idx, 'shoulder', e.target.value)}
                      placeholder="—"
                      aria-label={`Shoulder cm for ${row.size || `row ${idx + 1}`}`}
                      className="h-9 w-full border border-white/20 bg-[#0A0A0A] px-2.5 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      maxLength={24}
                      value={row.sleeve}
                      onChange={(e) => handleFieldChange(idx, 'sleeve', e.target.value)}
                      placeholder="—"
                      aria-label={`Sleeve cm for ${row.size || `row ${idx + 1}`}`}
                      className="h-9 w-full border border-white/20 bg-[#0A0A0A] px-2.5 font-mono text-xs text-white placeholder:text-neutral-600 focus:border-[#B85C62] focus:outline-none"
                    />
                  </td>
                  <td className="py-2 pl-2 text-right">
                    <button
                      type="button"
                      onClick={() => handleRemoveRow(idx)}
                      aria-label={`Remove size ${row.size || idx + 1}`}
                      className="inline-flex h-9 w-9 items-center justify-center border border-white/15 text-neutral-400 hover:border-[#B85C62] hover:text-[#D99A9D]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};
