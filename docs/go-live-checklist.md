# BhoomiAI Government Edition: Department Go-Live Checklist

This checklist specifies the statutory, legal, and operational prerequisites that the **Department of Revenue and Land Records** must execute outside this software codebase prior to production deployment.

---

## 1. Statutory Security & Safe-to-Host Audit
- [ ] **Empanelled Security Audit**: Obtain a formal **Safe-to-Host Audit Certificate** issued by an STQC-accredited or CERT-In empanelled auditing agency.
- [ ] **Static Application Security Testing (SAST)**: Complete on-premises source code audit with zero high/critical vulnerabilities.
- [ ] **Dynamic Application Security Testing (DAST)**: Run penetration testing against department-hosted staging infrastructure.
- [ ] **Network Hardening**: Verify reverse-proxy TLS termination (TLS 1.3), disable all outward internet egress, and confirm air-gapped status.

## 2. Infrastructure & Sovereign Hosting Approval
- [ ] **Hosting Authority Approval**: Formal written hosting sanction from National Informatics Centre (NIC), State Data Centre (SDC), or an authorized sovereign government cloud.
- [ ] **Database Partitioning**: Deploy hardened PostgreSQL with separate read/write roles and an append-only role without `UPDATE`/`DELETE` permissions for `audit_events`.
- [ ] **Storage Key Management**: Inject high-entropy hardware security module (HSM) or sovereign key vault encryption keys (`STORAGE_ENCRYPTION_KEY`).

## 3. Data Protection (DPDP Act 2023) & Legal Review
- [ ] **Legal Review by Law Department**: Official review of data minimization and purpose limitation under the Digital Personal Data Protection Act, 2023.
- [ ] **Exemptions & Statutory Grounds**: Document applicable government exemptions under DPDP Act Section 17 for land governance.
- [ ] **Data Retention Schedule**: Formally ratify the statutory document retention period (e.g. 7 years or permanent archival code).
- [ ] **Data Protection Officer (DPO)**: Designate a gazetted Revenue Officer as the Data Grievance Officer.

## 4. State Revenue System Integration
- [ ] **Departmental Interface Approval**: Written authorization from the State Land Records Commissioner for connecting to state database adapters (e.g. Bhulekh, Bhoomi, Dharani, Banglarbhumi).
- [ ] **Read-Only Credentials**: Issue dedicated read-only service tokens or mTLS certificates for querying existing Record of Rights (RoR).
- [ ] **Reconciliation Protocol**: Establish standard operating procedures (SOP) when physical deed dimensions conflict with digital records.

## 5. Accessibility & GIGW 3.0 Audit
- [ ] **STQC Website Certification**: Conduct formal GIGW 3.0 (Guidelines for Indian Government Websites) accessibility audit through STQC.
- [ ] **Assistive Technology Evaluation**: Validate full workflow with NVDA and JAWS screen readers with visually challenged staff.

## 6. Supervised Pilot & Field Verification
- [ ] **Held-Out Sample Evaluation**: Department supplies at least 100 anonymized physical records from varied revenue circles.
- [ ] **Accuracy Sign-Off**: Revenue Officers formally verify that field extraction achieves ≥90% accuracy with 0 silent errors.
- [ ] **Shadow-Mode Execution**: Run alongside manual data entry for 30 consecutive working days without autonomous auto-processing.

## 7. Operational Staff Training & Incident SOP
- [ ] **Maker-Checker Training**: Train Tehsildars, Kanoongos, and Patwaris on segregation of duties and conflict-of-interest prevention.
- [ ] **Incident Response Drill**: Test breach containment, audit log export, and forensic hash chain verification CLI.
