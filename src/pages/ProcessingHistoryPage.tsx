import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import {
  ConfidenceText,
  ValidationStatusText,
  VerificationStatusText,
  formatBytes,
  formatDateTime,
} from '../components/StatusText.tsx';
import { bhoomiApi } from '../services/api.ts';

export function ProcessingHistoryPage() {
  const [docs, setDocs] = useState<
    Array<{
      id: number;
      originalFilename: string;
      mimeType: string;
      fileSizeBytes: number;
      documentType: string;
      languageHint: string;
      processingStatus: string;
      currentStage: string;
      hasProcessedImage: boolean;
      errorMessage: string | null;
      uploadedByName: string;
      createdAt: string;
      ocrStatus: string | null;
      ocrEngine: string | null;
      ocrConfidence: number | null;
      ocrTimeMs: number | null;
      landRecordId: number | null;
      verificationStatus: string | null;
      validationStatus: string | null;
      overallConfidence: number | null;
    }>
  >([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await bhoomiApi.getDocuments();
      setDocs(res.documents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load processing history.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-[#0F1D2B]">Document Processing History</h2>
          <p className="text-sm text-[#5A6A79] mt-0.5">
            Chronological log of all document intakes, image preprocessing runs, OCR executions, and
            linked land records.
          </p>
        </div>
        <button
          type="button"
          onClick={loadHistory}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-[#334155] bg-white border border-[#CBD5E1] rounded-md hover:bg-[#F8FAFC] whitespace-nowrap self-start sm:self-auto"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="p-3.5 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#991B1B]">
          {error}
        </div>
      )}

      <div className="bg-white border border-[#DCE3E0] rounded-lg overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-[#5A6A79]">Loading processing history...</div>
        ) : docs.length === 0 ? (
          <div className="p-10 text-center">
            <p className="text-sm font-medium text-[#0F1D2B]">No documents processed yet.</p>
            <Link
              to="/upload"
              className="mt-3 inline-block text-xs font-medium text-[#14533C] hover:underline"
            >
              Upload your first land-record document →
            </Link>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E5EAE8] bg-[#FAFBFB] text-xs font-medium text-[#5A6A79]">
                  <th className="py-3 px-4">Doc ID</th>
                  <th className="py-3 px-4">Filename & Uploader</th>
                  <th className="py-3 px-4">Format & Size</th>
                  <th className="py-3 px-4">OCR Engine & Time</th>
                  <th className="py-3 px-4">Confidence</th>
                  <th className="py-3 px-4">Validation</th>
                  <th className="py-3 px-4">Verification</th>
                  <th className="py-3 px-4 text-right">Record</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5EAE8]">
                {docs.map((doc) => (
                  <tr key={doc.id} className="hover:bg-[#FAFBFB]">
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#5A6A79]">
                      DOC-{doc.id}
                    </td>
                    <td className="py-3 px-4">
                      <p className="font-medium text-[#0F1D2B]">{doc.originalFilename}</p>
                      <p className="text-xs text-[#5A6A79]">
                        {doc.uploadedByName} ·{' '}
                        <span className="font-mono tabular-nums">
                          {formatDateTime(doc.createdAt)}
                        </span>
                      </p>
                      {doc.errorMessage && (
                        <p className="text-xs text-[#B91C1C] mt-0.5">{doc.errorMessage}</p>
                      )}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#334155] whitespace-nowrap">
                      <div>{doc.documentType}</div>
                      <div className="text-[#5A6A79]">
                        {formatBytes(doc.fileSizeBytes)} · {doc.languageHint}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-xs text-[#334155] whitespace-nowrap">
                      <div>{doc.ocrEngine || '—'}</div>
                      <div className="text-[#5A6A79]">
                        {doc.ocrStatus || doc.processingStatus}
                        {doc.ocrTimeMs !== null ? ` · ${doc.ocrTimeMs}ms` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      {doc.overallConfidence !== null ? (
                        <ConfidenceText score={doc.overallConfidence} />
                      ) : (
                        <span className="text-xs text-[#94A3B8]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {doc.validationStatus ? (
                        <ValidationStatusText status={doc.validationStatus} />
                      ) : (
                        <span className="text-xs text-[#94A3B8]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      {doc.verificationStatus ? (
                        <VerificationStatusText status={doc.verificationStatus} />
                      ) : (
                        <span className="text-xs text-[#94A3B8]">—</span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap text-xs">
                      {doc.landRecordId ? (
                        <Link
                          to={`/records/${doc.landRecordId}`}
                          className="font-medium text-[#14533C] hover:underline"
                        >
                          Record #{doc.landRecordId}
                        </Link>
                      ) : (
                        <span className="text-[#94A3B8]">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
