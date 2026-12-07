export type OfficialPortalRole = "DM" | "DEPARTMENT_OFFICER" | "ADMIN";

export interface GovernmentPortalDef {
  id: string;
  slug: string;
  role: OfficialPortalRole;
  department: string;
  operatorId: string;
  href: string;
  title_i18n: { en: string; hi: string };
  subtitle_i18n: { en: string; hi: string };
}

export const GOVERNMENT_PORTALS: readonly GovernmentPortalDef[] = [
  {
    id: "DM",
    slug: "dm",
    role: "DM",
    department: "DM",
    operatorId: "DM-LKO-01",
    href: "/dm",
    title_i18n: {
      en: "District Magistrate (DM) Portal",
      hi: "जिलाधिकारी (DM) अपीलीय पोर्टल",
    },
    subtitle_i18n: {
      en: "Handles complaints escalated after a citizen's 2nd negative review. DM final closure is permanent.",
      hi: "नागरिक की दूसरी नकारात्मक प्रतिक्रिया पर एस्केलेट हुए मामले। जिलाधिकारी द्वारा अंतिम निस्तारण स्थायी होता है।",
    },
  },
  {
    id: "ELECTRICITY",
    slug: "electricity",
    role: "DEPARTMENT_OFFICER",
    department: "Electricity & Streetlighting",
    operatorId: "OFF-ELEC-01",
    href: "/official/electricity",
    title_i18n: {
      en: "Electricity & Streetlighting Portal",
      hi: "विद्युत एवं स्ट्रीटलाइट विभाग पोर्टल",
    },
    subtitle_i18n: {
      en: "Department desk for power supply faults, live-wire hazards, and streetlighting complaints.",
      hi: "बिजली आपूर्ति, तार व स्ट्रीटलाइट से जुड़ी शिकायतों का विभागीय डेस्क।",
    },
  },
  {
    id: "WATER",
    slug: "water",
    role: "DEPARTMENT_OFFICER",
    department: "Water Supply & Jal Board",
    operatorId: "OFF-WATER-01",
    href: "/official/water",
    title_i18n: {
      en: "Water Supply & Jal Board Portal",
      hi: "जल आपूर्ति एवं जल बोर्ड पोर्टल",
    },
    subtitle_i18n: {
      en: "Department desk for pipeline leaks, water shortage, and contamination issues.",
      hi: "पाइपलाइन रिसाव, जलापूर्ति व दूषित पानी की शिकायतों का विभागीय डेस्क।",
    },
  },
  {
    id: "DRAINAGE",
    slug: "drainage",
    role: "DEPARTMENT_OFFICER",
    department: "Drainage & Sewerage",
    operatorId: "OFF-DRAIN-01",
    href: "/official/drainage",
    title_i18n: {
      en: "Drainage & Sewerage Portal",
      hi: "जल निकासी एवं सीवर विभाग पोर्टल",
    },
    subtitle_i18n: {
      en: "Department desk for drain desilting, waterlogging, and sewer overflow complaints.",
      hi: "नाला सफाई, जलभराव व सीवर ओवरफ्लो शिकायतों का विभागीय डेस्क।",
    },
  },
  {
    id: "ROADS",
    slug: "roads",
    role: "DEPARTMENT_OFFICER",
    department: "Public Works & Roads",
    operatorId: "OFF-PWD-01",
    href: "/official/roads",
    title_i18n: {
      en: "Public Works & Roads Portal",
      hi: "लोक निर्माण एवं सड़क विभाग (PWD) पोर्टल",
    },
    subtitle_i18n: {
      en: "Department desk for pothole repair, road damage, and civic infrastructure.",
      hi: "सड़क मरम्मत व गड्ढों की शिकायतों का विभागीय डेस्क।",
    },
  },
  {
    id: "SANITATION",
    slug: "sanitation",
    role: "DEPARTMENT_OFFICER",
    department: "Solid Waste & Sanitation",
    operatorId: "OFF-SWM-01",
    href: "/official/sanitation",
    title_i18n: {
      en: "Solid Waste & Sanitation Portal",
      hi: "स्वच्छता एवं ठोस अपशिष्ट पोर्टल",
    },
    subtitle_i18n: {
      en: "Department desk for garbage collection, sanitation, and municipal cleaning.",
      hi: "कचरा संग्रहण व स्वच्छता शिकायतों का विभागीय डेस्क।",
    },
  },
  {
    id: "DISASTER",
    slug: "disaster",
    role: "DEPARTMENT_OFFICER",
    department: "Disaster & Structural Safety",
    operatorId: "OFF-SDMA-01",
    href: "/official/disaster",
    title_i18n: {
      en: "Disaster & Structural Safety Portal",
      hi: "आपदा एवं संरचना सुरक्षा पोर्टल",
    },
    subtitle_i18n: {
      en: "Emergency desk for structural collapse, open manholes, and public safety hazards.",
      hi: "भवन/मैनहोल व संरचनात्मक आपदा शिकायतों का डेस्क।",
    },
  },
  {
    id: "FIRE",
    slug: "fire",
    role: "DEPARTMENT_OFFICER",
    department: "Fire & Disaster Response",
    operatorId: "OFF-FIRE-01",
    href: "/official/fire",
    title_i18n: {
      en: "Fire & Emergency Response Portal",
      hi: "अग्निशमन एवं आपातकाल पोर्टल",
    },
    subtitle_i18n: {
      en: "Department desk for fire, gas leak, and immediate emergency response.",
      hi: "आग व गैस रिसाव आपातकालीन शिकायतों का डेस्क।",
    },
  },
  {
    id: "GENERAL",
    slug: "general",
    role: "DEPARTMENT_OFFICER",
    department: "General Municipal Grievance",
    operatorId: "OFF-GEN-01",
    href: "/official/general",
    title_i18n: {
      en: "General Municipal Grievance Portal",
      hi: "सामान्य नगर शिकायत पोर्टल",
    },
    subtitle_i18n: {
      en: "Helpdesk for uncategorized municipal and civic administration requests.",
      hi: "सामान्य नगर निगम एवं नागरिक सेवाओं का शिकायत डेस्क।",
    },
  },
  {
    id: "ALL",
    slug: "all",
    role: "ADMIN",
    department: "ALL",
    operatorId: "OFF-LKO-01",
    href: "/official",
    title_i18n: {
      en: "All Desks (Municipal Nodal View)",
      hi: "सभी विभाग डेस्क (नोडल दृश्य)",
    },
    subtitle_i18n: {
      en: "Unified multi-department oversight view across all municipal desks.",
      hi: "सभी नगर विभागों की एकीकृत निगरानी।",
    },
  },
] as const;

export function findPortalBySlugOrDepartment(value: string | null | undefined): GovernmentPortalDef | undefined {
  const cleaned = (value ?? "").trim().toLowerCase();
  if (!cleaned) return undefined;
  return GOVERNMENT_PORTALS.find(
    (p) =>
      p.slug === cleaned ||
      p.id.toLowerCase() === cleaned ||
      p.department.toLowerCase() === cleaned ||
      p.operatorId.toLowerCase() === cleaned,
  );
}

export function inferRoleFromDepartment(department: string | undefined): OfficialPortalRole {
  const upper = (department ?? "ALL").trim().toUpperCase();
  if (upper === "DM") return "DM";
  if (upper === "ALL") return "ADMIN";
  return "DEPARTMENT_OFFICER";
}
