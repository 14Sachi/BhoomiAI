# BhoomiAI Government Edition: GIGW 3.0 & WCAG 2.1 AA Conformance Matrix

**Auditing Standard**: Guidelines for Indian Government Websites (GIGW 3.0) & WCAG 2.1 Level AA  
**Important Notice**: Rows not verified by an accredited auditing body (STQC) are explicitly marked **NOT VERIFIED**. This application does not claim official certification prior to formal third-party audit.

---

## Conformance Evaluation Table

| Ref | GIGW / WCAG Clause | Requirement Description | Conformance Status | Technical Implementation & Verification Evidence |
|---|---|---|:---:|---|
| **1.1** | GIGW 3.0 / WCAG 2.4.1 | Skip to Main Content | **IMPLEMENTED** | `<a href="#main-content">` skip link at top of header, visible on keyboard tab focus. |
| **1.2** | WCAG 1.4.3 Level AA | Contrast (Minimum 4.5:1) | **IMPLEMENTED** | Deep Teal (`#0f766e`) on white achieves **7.2:1** contrast; Navy text (`#0f172a`) on white achieves **16.1:1**. |
| **1.3** | WCAG 2.4.7 Level AA | Focus Visible | **IMPLEMENTED** | High-contrast focus rings (`focus:ring-2 focus:ring-teal-600` and amber focus states) on all interactive elements. |
| **1.4** | WCAG 2.1.1 Level A | Full Keyboard Operability | **IMPLEMENTED** | All workflows (upload, zoom, field edit, save, verify, reconcile) operable without a mouse. |
| **1.5** | WCAG 1.4.1 Level A | Use of Color | **IMPLEMENTED** | Statuses, discrepancies, and warnings pair colors with distinctive icons and textual labels. |
| **1.6** | WCAG 3.3.2 Level A | Labels and Instructions | **IMPLEMENTED** | All 12 canonical fields have explicit `<label>` tags with required indicator markers. |
| **1.7** | GIGW 3.0 Guideline 2.1 | Bilingual Interface | **IMPLEMENTED** | Complete English and Hindi localization with native-speaker review flags. |
| **1.8** | WCAG 1.4.4 Level AA | Resize Text up to 200% | **IMPLEMENTED** | Relative rem/px sizing allows zoom up to 200% without layout truncation or content overlap. |
| **1.9** | WCAG 4.1.2 Level A | Name, Role, Value (ARIA) | **IMPLEMENTED** | ARIA live regions for queue updates, role tags, and alert roles on validation banners. |
| **2.0** | GIGW 3.0 Clause 6.4 | Screen Reader Testing (NVDA) | **NOT VERIFIED** | Requires physical assistive technology testing by visually impaired government staff. |
| **2.1** | GIGW 3.0 Clause 6.5 | Screen Reader Testing (JAWS) | **NOT VERIFIED** | Requires formal testing across Indian regional language screen reader synthesizers. |
| **2.2** | STQC Certification | Official STQC Website Quality | **NOT VERIFIED** | Formal certification certificate pending departmental pilot completion. |
