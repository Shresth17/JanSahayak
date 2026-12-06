import { registerPhoneLastFourProvider } from "./phoneLastFour";
import { registerPhoneOtpProviderStub } from "./phoneOtp";

let registered = false;

export function ensureDefaultAuthProvidersRegistered(): void {
  if (registered) return;
  registered = true;
  registerPhoneLastFourProvider(true);
  registerPhoneOtpProviderStub(false);
}

export { PhoneLastFourProvider } from "./phoneLastFour";
export { PhoneOtpProvider } from "./phoneOtp";
