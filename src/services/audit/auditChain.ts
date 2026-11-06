/**
 * BhoomiAI - Tamper-Evident Audit Chain Service
 * Implements cryptographic SHA-256 hash chaining for all system actions.
 * Honest disclaimer: Tamper-evident, not tamper-proof.
 */

import { createHash } from 'crypto';
import { AuditEvent, UserRole } from '../../types/index.ts';

export const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

export interface ChainVerificationResult {
  isValid: boolean;
  totalEventsVerified: number;
  genesisHashVerified: boolean;
  brokenEventNumber?: number;
  brokenEventId?: string;
  errorMessage?: string;
  verifiedAt: string;
}

export class AuditChainService {
  /**
   * Deterministically calculates SHA-256 hash of an audit event payload
   */
  public calculateEventHash(
    previousHash: string,
    eventNumber: number,
    timestamp: string,
    eventType: string,
    recordId: string | undefined,
    actorId: string,
    actorRole: UserRole,
    actionDetails: Record<string, unknown>
  ): string {
    // Sort keys in actionDetails for canonical serialization
    const sortedKeys = Object.keys(actionDetails).sort();
    const sortedPayload: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      sortedPayload[key] = actionDetails[key];
    }

    const payloadString = [
      previousHash,
      eventNumber.toString(),
      timestamp,
      eventType,
      recordId || 'NO_RECORD',
      actorId,
      actorRole,
      JSON.stringify(sortedPayload),
    ].join('::');

    return createHash('sha256').update(payloadString, 'utf8').digest('hex');
  }

  /**
   * Verifies the full audit chain integrity from genesis to the latest event
   */
  public verifyChain(events: AuditEvent[]): ChainVerificationResult {
    const verifiedAt = new Date().toISOString();

    if (!events || events.length === 0) {
      return {
        isValid: true,
        totalEventsVerified: 0,
        genesisHashVerified: true,
        verifiedAt,
      };
    }

    // Sort by eventNumber ascending
    const sorted = [...events].sort((a, b) => a.eventNumber - b.eventNumber);

    for (let i = 0; i < sorted.length; i++) {
      const current = sorted[i];

      // Verify sequence number continuity
      if (current.eventNumber !== i + 1) {
        return {
          isValid: false,
          totalEventsVerified: i,
          genesisHashVerified: true,
          brokenEventNumber: current.eventNumber,
          brokenEventId: current.id,
          errorMessage: `Sequence gap detected: expected event #${i + 1}, found #${current.eventNumber}`,
          verifiedAt,
        };
      }

      // Genesis check
      if (i === 0) {
        if (current.previousHash !== GENESIS_HASH) {
          return {
            isValid: false,
            totalEventsVerified: 0,
            genesisHashVerified: false,
            brokenEventNumber: 1,
            brokenEventId: current.id,
            errorMessage: 'Genesis event previousHash does not match official genesis constant',
            verifiedAt,
          };
        }
      } else {
        // Link check with previous event
        const previous = sorted[i - 1];
        if (current.previousHash !== previous.hash) {
          return {
            isValid: false,
            totalEventsVerified: i,
            genesisHashVerified: true,
            brokenEventNumber: current.eventNumber,
            brokenEventId: current.id,
            errorMessage: `Hash chain link broken at event #${current.eventNumber}. previousHash (${current.previousHash.slice(0, 8)}...) does not match event #${previous.eventNumber} hash (${previous.hash.slice(0, 8)}...)`,
            verifiedAt,
          };
        }
      }

      // Recompute and verify current event hash
      const expectedHash = this.calculateEventHash(
        current.previousHash,
        current.eventNumber,
        current.timestamp,
        current.eventType,
        current.recordId,
        current.actorId,
        current.actorRole,
        current.actionDetails
      );

      if (current.hash !== expectedHash) {
        return {
          isValid: false,
          totalEventsVerified: i,
          genesisHashVerified: true,
          brokenEventNumber: current.eventNumber,
          brokenEventId: current.id,
          errorMessage: `Payload tampering detected at event #${current.eventNumber}. Stored hash does not match computed cryptographic hash.`,
          verifiedAt,
        };
      }
    }

    return {
      isValid: true,
      totalEventsVerified: sorted.length,
      genesisHashVerified: true,
      verifiedAt,
    };
  }

  /**
   * Export audit log to CSV for official auditor download
   */
  public exportToCsv(events: AuditEvent[]): string {
    const headers = [
      'EventNumber',
      'Timestamp',
      'EventType',
      'RecordId',
      'ActorId',
      'ActorEmail',
      'ActorRole',
      'Hash',
      'PreviousHash',
      'ActionDetails',
    ];

    const rows = events.map((e) => [
      e.eventNumber,
      `"${e.timestamp}"`,
      `"${e.eventType}"`,
      `"${e.recordId || ''}"`,
      `"${e.actorId}"`,
      `"${e.actorEmail}"`,
      `"${e.actorRole}"`,
      `"${e.hash}"`,
      `"${e.previousHash}"`,
      `"${JSON.stringify(e.actionDetails).replace(/"/g, '""')}"`,
    ]);

    return [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
  }
}

export const auditChainService = new AuditChainService();
