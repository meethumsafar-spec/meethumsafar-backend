export const formatDistance = (distance) => {
  const value = Number(distance);

  if (!Number.isFinite(value) || value < 0) return "0m";

  if (value < 1) {
    const meters = Math.round(value * 1000);
    return `${meters}m`;
  }

  if (Number.isInteger(value)) {
    return `${value}km`;
  }

  return `${value.toFixed(1)}km`;
};

export const calculateAge = (dob) => {
  if (!dob) return null;

  const birthDate = new Date(dob);
  const today = new Date();

  let age = today.getFullYear() - birthDate.getFullYear();

  const month = today.getMonth() - birthDate.getMonth();

  if (
    month < 0 ||
    (month === 0 && today.getDate() < birthDate.getDate())
  ) {
    age--;
  }

  return age;
};