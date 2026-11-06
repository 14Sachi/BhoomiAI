/**
 * BhoomiAI - Single Sign-On (OIDC / SAML 2.0) Adapter Interface
 * Provides standard pluggable contract for State Government Identity Providers (e.g. MeriPehchan / Jan Parichay).
 *
 * NOTE: This is an architectural adapter interface. Do not claim active integration with any government SSO
 * until the department supplies authorized federation metadata, client certificates, and approved claims mapping.
 */

import { UserRole } from '../../types/index.ts';

export interface SsoUserProfile {
  subjectId: string;
  email: string;
  fullName: string;
  departmentCode: string;
  roleClaim?: string;
  issuer: string;
  rawClaims: Record<string, unknown>;
}

export interface SsoProviderConfig {
  providerName: string;
  issuerUrl: string;
  clientId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string;
  samlMetadataXmlUrl?: string;
  roleMapping: Record<string, UserRole>;
}

export interface ISsoAdapter {
  providerName: string;
  generateAuthUrl(state: string, nonce: string): string;
  validateCallback(authCodeOrAssertion: string): Promise<SsoUserProfile>;
  mapClaimsToRole(claims: Record<string, unknown>): UserRole;
}

export class MockGovernmentSsoAdapter implements ISsoAdapter {
  public providerName = 'State SSO Federation (Demo Mock Interface)';

  public generateAuthUrl(state: string, nonce: string): string {
    return `/auth/mock-sso?state=${encodeURIComponent(state)}&nonce=${encodeURIComponent(nonce)}`;
  }

  public async validateCallback(authCodeOrAssertion: string): Promise<SsoUserProfile> {
    if (!authCodeOrAssertion) {
      throw new Error('SSO assertion token missing');
    }

    return {
      subjectId: 'sso-gov-user-9876',
      email: 'sso.officer@bhoomi.gov.in',
      fullName: 'Vikramaditya Patil',
      departmentCode: 'REV_NAGPUR_04',
      roleClaim: 'REVENUE_SUPERVISOR',
      issuer: 'https://idp.state.gov.in/auth/realms/revenue',
      rawClaims: {
        acr: 'loa3',
        department: 'Revenue & Land Records',
        designation: 'Sub-Divisional Magistrate',
      },
    };
  }

  public mapClaimsToRole(claims: Record<string, unknown>): UserRole {
    const claim = (claims.roleClaim as string) || '';
    if (claim.includes('ADMIN')) return 'admin';
    if (claim.includes('SUPERVISOR') || claim.includes('SDM')) return 'supervisor';
    if (claim.includes('INSPECTOR') || claim.includes('REVIEWER')) return 'reviewer';
    if (claim.includes('AUDIT')) return 'auditor';
    return 'operator';
  }
}

export const ssoAdapter = new MockGovernmentSsoAdapter();
