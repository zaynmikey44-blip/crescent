import React, { useEffect } from 'react';
import { X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';

export type LegalDocType = 'terms' | 'privacy' | null;

export const LegalModal: React.FC<{
  doc: LegalDocType;
  onClose: () => void;
}> = ({ doc, onClose }) => {
  useEffect(() => {
    if (!doc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doc, onClose]);

  return (
    <AnimatePresence>
      {doc && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-md"
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label={doc === 'terms' ? 'Terms of Service' : 'Privacy Policy'}
        >
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.22 }}
            onClick={(e) => e.stopPropagation()}
            className="relative max-h-[82vh] w-full max-w-xl overflow-y-auto border border-[#B85C62]/35 bg-[#070709]/95 p-6 sm:p-8 text-white backdrop-blur-lg"
          >
            <div className="mb-6 flex items-center justify-between border-b border-white/15 pb-4">
              <h2 className="font-display text-2xl tracking-wide text-[#D99A9D]">
                {doc === 'terms' ? 'Terms of Service' : 'Privacy Policy'}
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close document"
                className="flex h-10 w-10 items-center justify-center border border-white/25 text-white transition-colors hover:border-[#B85C62] hover:text-[#D99A9D]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {doc === 'terms' ? (
              <div className="space-y-4 text-sm leading-relaxed text-neutral-300">
                <p>
                  Welcome to CRESCENT. By registering for Early Access, creating a customer account, or placing an order
                  through our official store, you agree to the terms outlined below.
                </p>
                <p>
                  <strong className="text-white">Exclusivity & Drops:</strong> CRESCENT garments are produced in limited
                  batches. Adding a piece to your shopping bag does not reserve inventory until card payment is
                  authorized and verified.
                </p>
                <p>
                  <strong className="text-white">Payment Methods:</strong> Purchases are processed via encrypted
                  NardoPay card checkout (Visa / Mastercard) or confirmed directly through official CRESCENT WhatsApp
                  ordering where enabled.
                </p>
                <p>
                  <strong className="text-white">Intellectual Property:</strong> The CRESCENT name, calligraphic emblem,
                  garment silhouettes, and photography remain the sole intellectual property of CRESCENT.
                </p>
              </div>
            ) : (
              <div className="space-y-4 text-sm leading-relaxed text-neutral-300">
                <p>
                  CRESCENT respects your privacy. This policy explains what information we collect and how it is protected.
                </p>
                <p>
                  <strong className="text-white">Early Access Phone Numbers:</strong> Mobile numbers submitted on the
                  Early Access landing page are stored securely and used solely to notify subscribers of official
                  CRESCENT drop openings and private releases.
                </p>
                <p>
                  <strong className="text-white">Customer & Order Data:</strong> Account credentials, shipping addresses,
                  and order records are kept strictly confidential and accessible only to you and the authorized CRESCENT
                  owner.
                </p>
                <p>
                  <strong className="text-white">Payment Security:</strong> Card payments are processed directly
                  through encrypted NardoPay hosted checkout; card credentials are never stored on CRESCENT servers.
                </p>
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
