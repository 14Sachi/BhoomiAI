/**
 * BhoomiAI Government Edition - i18n Localization
 * Official bilingual UI strings (English & Hindi).
 * Note: Hindi translations include native-speaker review verification flags.
 */

export type Language = 'en' | 'hi';

export interface TranslationDictionary {
  appName: string;
  subTitle: string;
  disclaimer: string;
  disclaimerShort: string;
  auditReadyBadge: string;
  ruleBasedBadge: string;
  roles: {
    operator: string;
    reviewer: string;
    supervisor: string;
    auditor: string;
    admin: string;
  };
  nav: {
    dashboard: string;
    upload: string;
    queue: string;
    records: string;
    reconciliation: string;
    reports: string;
    audit: string;
    admin: string;
    help: string;
    logout: string;
  };
  fields: {
    owner_name: string;
    survey_number: string;
    khasra_number: string;
    khata_number: string;
    area: string;
    area_unit: string;
    village: string;
    tehsil: string;
    district: string;
    land_type: string;
    ownership_type: string;
    mutation_number: string;
    registration_number: string;
    ulpin: string;
  };
  status: {
    QUEUED: string;
    PROCESSING: string;
    PENDING_REVIEW: string;
    VERIFIED: string;
    APPROVED: string;
    REJECTED: string;
  };
  buttons: {
    saveDraft: string;
    verifyRecord: string;
    approveRecord: string;
    reopenRecord: string;
    rejectRecord: string;
    runReconciliation: string;
    verifyAuditChain: string;
    exportCsv: string;
    exportAuditLog: string;
    switchRole: string;
    uploadDocument: string;
    useCamera: string;
    cancel: string;
    close: string;
  };
  messages: {
    notAvailable: string;
    matchedByPattern: string;
    makerCheckerViolation: string;
    tamperEvidentChainValid: string;
    handwritingWarning: string;
    reconciliationMatch: string;
    reconciliationMismatch: string;
    offlineModeActive: string;
  };
}

export const translations: Record<Language, TranslationDictionary> = {
  en: {
    appName: 'BhoomiAI Government Edition',
    subTitle: 'Revenue & Land Records Digitization, Verification & Reconciliation System',
    disclaimer:
      'Assistive tool. Official verification required. Format validity is not proof of ownership. The system never decides legal validity.',
    disclaimerShort: 'Assistive tool. Official verification required. Not proof of ownership.',
    auditReadyBadge: 'Ready for Safe-to-Host Audit',
    ruleBasedBadge: 'Rule-based extraction + Human verification',
    roles: {
      operator: 'Data Entry Operator',
      reviewer: 'Revenue Inspector (Reviewer)',
      supervisor: 'Sub-Divisional Officer (Supervisor)',
      auditor: 'Vigilance & Security Auditor',
      admin: 'State System Administrator',
    },
    nav: {
      dashboard: 'Dashboard',
      upload: 'Upload Document',
      queue: 'Verification Queue',
      records: 'All Land Records',
      reconciliation: 'State RoR Reconciliation',
      reports: 'Accuracy & Reports',
      audit: 'Tamper-Evident Audit',
      admin: 'Administration',
      help: 'User Manual & GIGW',
      logout: 'Sign Out',
    },
    fields: {
      owner_name: 'Landholder / Khatedar Name',
      survey_number: 'Survey Number',
      khasra_number: 'Khasra Number',
      khata_number: 'Khata / Khatauni Number',
      area: 'Total Area',
      area_unit: 'Area Unit',
      village: 'Village (Gram)',
      tehsil: 'Tehsil / Taluka',
      district: 'District (Zila)',
      land_type: 'Land Classification',
      ownership_type: 'Tenure / Ownership Type',
      mutation_number: 'Mutation Number (Dakhil Kharij)',
      registration_number: 'Registration / Deed Number',
      ulpin: 'ULPIN (14-Char Bhu-Aadhaar)',
    },
    status: {
      QUEUED: 'Queued for OCR',
      PROCESSING: 'Processing OCR',
      PENDING_REVIEW: 'Pending Verification',
      VERIFIED: 'Reviewer Verified',
      APPROVED: 'Supervisor Approved',
      REJECTED: 'Returned / Rejected',
    },
    buttons: {
      saveDraft: 'Save Changes (Draft)',
      verifyRecord: 'Verify Record (Reviewer)',
      approveRecord: 'Approve Record (Supervisor)',
      reopenRecord: 'Reopen for Re-evaluation',
      rejectRecord: 'Reject Document',
      runReconciliation: 'Compare with Digital RoR',
      verifyAuditChain: 'Verify Hash Chain Integrity',
      exportCsv: 'Export Records (CSV)',
      exportAuditLog: 'Download Audit Log',
      switchRole: 'Switch Role (Pilot Demo)',
      uploadDocument: 'Choose File (PDF/Image)',
      useCamera: 'Capture via Camera',
      cancel: 'Cancel',
      close: 'Close',
    },
    messages: {
      notAvailable: 'Not available',
      matchedByPattern: 'Matched by pattern',
      makerCheckerViolation:
        'Maker-Checker Violation: You cannot verify a record whose latest edit was made by you.',
      tamperEvidentChainValid: 'Cryptographic SHA-256 hash chain verified intact from genesis.',
      handwritingWarning:
        'Contains legacy cursive handwriting. Handwriting is not auto-processed; routed to manual verification.',
      reconciliationMatch: '100% Match with Digital RoR record.',
      reconciliationMismatch: 'Discrepancies identified against Digital RoR record.',
      offlineModeActive: 'Offline Shell Active. Records and documents are never cached locally.',
    },
  },
  hi: {
    appName: 'भूमि एआई - शासकीय संस्करण',
    subTitle: 'राजस्व एवं भू-अभिलेख डिजिटलीकरण, सत्यापन एवं समाधान प्रणाली',
    disclaimer:
      'सहायक उपकरण। आधिकारिक सत्यापन अनिवार्य है। प्रारूप की वैधता स्वामित्व का प्रमाण नहीं है। प्रणाली कभी भी स्वामित्व या विधिक वैधता तय नहीं करती है। [Flagged for native-speaker review]',
    disclaimerShort:
      'सहायक उपकरण। आधिकारिक सत्यापन अनिवार्य। स्वामित्व का प्रमाण नहीं। [Flagged for native-speaker review]',
    auditReadyBadge: 'सुरक्षित होस्टिंग (Safe-to-Host) ऑडिट हेतु तत्पर',
    ruleBasedBadge: 'नियम-आधारित निष्कर्षण + मानव सत्यापन',
    roles: {
      operator: 'डाटा एंट्री ऑपरेटर',
      reviewer: 'राजस्व निरीक्षक / कानूनगो (समीक्षक)',
      supervisor: 'नायब तहसीलदार / उपखंड अधिकारी (पर्यवेक्षक)',
      auditor: 'सतर्कता एवं सुरक्षा लेखा परीक्षक',
      admin: 'राज्य प्रणाली प्रशासक',
    },
    nav: {
      dashboard: 'डैशबोर्ड',
      upload: 'दस्तावेज़ अपलोड',
      queue: 'सत्यापन कतार',
      records: 'भू-अभिलेख सूची',
      reconciliation: 'अधिकार अभिलेख मिलान',
      reports: 'सटीकता एवं रिपोर्ट',
      audit: 'अपरिवर्तनीय ऑडिट ट्रेल',
      admin: 'प्रशासनिक सेटिंग्स',
      help: 'उपयोगकर्ता मार्गदर्शिका',
      logout: 'लॉग आउट',
    },
    fields: {
      owner_name: 'खातेदार / भूमि स्वामी का नाम',
      survey_number: 'सर्वे नंबर',
      khasra_number: 'खसरा संख्या',
      khata_number: 'खाता / खतौनी संख्या',
      area: 'कुल क्षेत्रफल (रकबा)',
      area_unit: 'माप की इकाई',
      village: 'ग्राम (मौजा)',
      tehsil: 'तहसील / तालुका',
      district: 'जिला (मंडल)',
      land_type: 'भूमि का प्रकार (किस्म)',
      ownership_type: 'स्वामित्व का स्वरूप',
      mutation_number: 'दाखिल-खारिज (म्यूटेशन) संख्या',
      registration_number: 'पंजीकरण / विलेख संख्या',
      ulpin: 'भू-आधार (14-अंकीय यूएलपीआईएन)',
    },
    status: {
      QUEUED: 'ओसीआर कतार में',
      PROCESSING: 'प्रसंस्करण जारी',
      PENDING_REVIEW: 'सत्यापन हेतु लंबित',
      VERIFIED: 'समीक्षक द्वारा सत्यापित',
      APPROVED: 'पर्यवेक्षक द्वारा स्वीकृत',
      REJECTED: 'अस्वीकृत / वापस',
    },
    buttons: {
      saveDraft: 'प्रारूप सहेजें',
      verifyRecord: 'अभिलेख सत्यापित करें',
      approveRecord: 'स्वीकृति प्रदान करें',
      reopenRecord: 'पुनर्मूल्यांकन हेतु खोलें',
      rejectRecord: 'अस्वीकार करें',
      runReconciliation: 'डिजिटल अभिलेख से तुलना करें',
      verifyAuditChain: 'ऑडिट श्रृंखला अखंडता जांचें',
      exportCsv: 'सीएसवी निर्यात',
      exportAuditLog: 'ऑडिट लॉग डाउनलोड',
      switchRole: 'भूमिका बदलें (पायलट प्रदर्शन)',
      uploadDocument: 'फ़ाइल चुनें (पीडीएफ/छवि)',
      useCamera: 'कैमरे से स्कैन करें',
      cancel: 'रद्द करें',
      close: 'बंद करें',
    },
    messages: {
      notAvailable: 'उपलब्ध नहीं',
      matchedByPattern: 'पैटर्न से मिलान',
      makerCheckerViolation:
        'निर्माता-समीक्षक अलगाव नियम: आप उस अभिलेख को सत्यापित नहीं कर सकते जिसका अंतिम संपादन आपने किया है।',
      handwritingWarning:
        'हस्तलिखित टिप्पणी पाई गई। सुरक्षा नीति अनुसार हस्तलिखित अभिलेख स्वतः प्रसंस्कृत नहीं होते; मानवीय समीक्षा आवश्यक है।',
      reconciliationMatch: 'डिजिटल रिकॉर्ड के साथ शत-प्रतिशत मिलान।',
      reconciliationMismatch: 'डिजिटल रिकॉर्ड से विसंगतियां पाई गईं।',
      tamperEvidentChainValid: 'एसएचए-256 हैश श्रृंखला अखंडता सत्यापित।',
      offlineModeActive: 'ऑफलाइन शैल सक्रिय। कोई भी रिकॉर्ड स्थानीय रूप से कैश नहीं किया जाता।',
    },
  },
};
