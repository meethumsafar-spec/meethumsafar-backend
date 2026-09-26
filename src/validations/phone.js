export const isValidPhoneNumber = (phone) => {
  if (!phone || typeof phone !== "string") {
    return false;
  }

  const normalizedPhone = phone.replace(/\s|-/g, "");

  // Indian mobile number: 10 digits, starts with 6-9
  return /^[6-9]\d{9}$/.test(normalizedPhone);
};

export const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);