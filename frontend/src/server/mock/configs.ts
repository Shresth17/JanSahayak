import type { PortalConfig } from "@/core/api/schemas";
import { evaluateDemoGuard } from "@/core/config/env";

export type MockCartridgeId = "up-jansunwai-1076" | "enterprise-ops-v1";

function buildAuthConfig(cartridgeConsent: string): PortalConfig["auth"] {
  const guard = evaluateDemoGuard();
  return {
    method: guard.authMode === "otp" ? "phone_otp" : "phone_last4",
    demoBanner: guard.forceDemoBanner,
    consentVersion: cartridgeConsent,
  };
}

export function getSamplePortalConfig(cartridgeId: MockCartridgeId): PortalConfig {
  if (cartridgeId === "enterprise-ops-v1") {
    return {
      portalName: {
        hi: "जनसहायक • एंटरप्राइज़ सहायता",
        en: "janSahayak • Enterprise Ops",
      },
      logo: "/icons/icon-192.svg",
      welcomeTitle: {
        hi: "एंटरप्राइज़ ऑप्स सहायता में स्वागत है",
        en: "Welcome to Enterprise Ops Support",
      },
      welcomeBody: {
        hi: "अपनी सेवा, ऑर्डर या सिस्टम समस्या यहाँ साझा करें।",
        en: "Report an order, workspace, or operational issue in one message.",
      },
      quickActions: [
        {
          id: "order-delay",
          label: { hi: "ऑर्डर में देरी", en: "Order delay" },
          prompt: {
            hi: "मेरे ऑर्डर की डिलीवरी में देरी हो रही है।",
            en: "My enterprise order shipment is delayed and needs escalation.",
          },
          icon: "package",
        },
        {
          id: "service-outage",
          label: { hi: "सेवा बंद होना", en: "Service outage" },
          prompt: {
            hi: "हमारे रीजन में मुख्य प्रणाली काम नहीं कर रही है।",
            en: "We are facing a service outage at our regional site.",
          },
          icon: "alert",
        },
        {
          id: "access-billing",
          label: { hi: "एक्सेस या बिलिंग", en: "Access & billing" },
          prompt: {
            hi: "खाता एक्सेस या इनवॉइस में सहायता चाहिए।",
            en: "Need assistance with account access or invoice mismatch.",
          },
          icon: "file-text",
        },
      ],
      supportedLanguages: ["hi", "en"],
      uploadLimits: {
        imageMB: 10,
        audioSeconds: 90,
        maxImages: 4,
      },
      showEta: true,
      disclaimer: {
        hi: "आपके द्वारा दी गई जानकारी केवल सेवा सहायता और ट्रैकिंग के लिए उपयोग होती है।",
        en: "Submitted details are used solely to triage and resolve your support request.",
      },
      cartridgeId: "enterprise-ops-v1",
      auth: buildAuthConfig("dpdp-enterprise-v1"),
      features: {
        voiceReplies: true,
        onboardingProfile: true,
        browserTts: true,
        pwaInstallPrompt: false,
      },
      location: {
        levels: [
          {
            id: "region",
            label: { hi: "रीजन", en: "Region" },
            source: "api",
            required: false,
          },
        ],
      },
      profileFields: [
        {
          id: "account_order_id",
          label: { hi: "खाता / ऑर्डर आईडी", en: "Account / Order ID" },
          kind: "text",
          optional: true,
          pattern: "^[A-Za-z0-9-]{4,24}$",
          placeholder: { hi: "उदा. ORD-4821", en: "e.g. ORD-4821" },
        },
      ],
    };
  }

  return {
    portalName: {
      hi: "जनसहायक • जनसुनवाई",
      en: "janSahayak • Citizen Portal",
    },
    logo: "/icons/icon-192.svg",
    welcomeTitle: {
      hi: "जनसहायक में आपका स्वागत है",
      en: "Welcome to janSahayak",
    },
    welcomeBody: {
      hi: "अपनी समस्या बोलकर, लिखकर या फ़ोटो के साथ एक ही संदेश में भेजें।",
      en: "Share your complaint using voice, photo, and text together in one message.",
    },
    quickActions: [
      {
        id: "water",
        label: { hi: "पेयजल समस्या", en: "Water supply issue" },
        prompt: {
          hi: "हमारे क्षेत्र में पिछले तीन दिनों से पीने का पानी नहीं आ रहा है।",
          en: "There has been no drinking water supply in our locality for three days.",
        },
        icon: "droplets",
      },
      {
        id: "electricity",
        label: { hi: "बिजली कटौती / खंभा", en: "Power outage / pole" },
        prompt: {
          hi: "बिजली का ट्रांसफार्मर खराब है और लगातार कटौती हो रही है।",
          en: "The electricity transformer is faulty and power has been out.",
        },
        icon: "zap",
      },
      {
        id: "road",
        label: { hi: "सड़क व जलभराव", en: "Road & drainage" },
        prompt: {
          hi: "मुख्य सड़क पर गड्ढे और जलभराव से आवागमन बाधित है।",
          en: "Potholes and waterlogging on the main road are blocking movement.",
        },
        icon: "map-pin",
      },
      {
        id: "sanitation",
        label: { hi: "सफाई व कचरा", en: "Sanitation & waste" },
        prompt: {
          hi: "सप्ताह भर से कचरा उठाने की गाड़ी नहीं आई है।",
          en: "Waste collection has not happened in our area for a week.",
        },
        icon: "sparkles",
      },
    ],
    supportedLanguages: ["hi", "en"],
    uploadLimits: {
      imageMB: 5,
      audioSeconds: 120,
      maxImages: 3,
    },
    showEta: true,
    disclaimer: {
      hi: "यह पोर्टल आपकी शिकायत को सही विभाग तक पहुँचाने में सहायता करता है।",
      en: "This portal helps route your complaint to the appropriate department.",
    },
    cartridgeId: "up-jansunwai-1076",
    auth: buildAuthConfig("dpdp-up-v1"),
    features: {
      voiceReplies: true,
      onboardingProfile: true,
      browserTts: true,
      pwaInstallPrompt: false,
    },
    location: {
      levels: [
        {
          id: "district",
          label: { hi: "जनपद", en: "District" },
          source: "api",
          required: false,
        },
        {
          id: "block",
          label: { hi: "विकासखंड / वार्ड", en: "Block / Ward" },
          source: "api",
          required: false,
          parentLevelId: "district",
        },
      ],
    },
    profileFields: [],
  };
}
