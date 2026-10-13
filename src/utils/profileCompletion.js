const isFilled = (value) => {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.some((item) => isFilled(item));
  if (typeof value === "object") return Object.values(value).some((item) => isFilled(item));
  return true;
};

export const getProfileCompletion = (profile) => {
  if (!profile) return 0;

  const fields = [
    profile.fullName,
    profile.about,
    profile.email,
    profile.dob,
    profile.gender,
    profile.height,
    profile.location?.coordinates?.length === 2 &&
      profile.location.coordinates.every(Number.isFinite),
    profile.images,
    profile.profession,
    profile.professionDetails,
    profile.interests,
    profile.lookingFor,
    profile.whatImReallyInto,
    profile.lifestyle?.drinking,
    profile.lifestyle?.smoking,
    profile.lifestyle?.workout,
    profile.lifestyle?.kids,
    profile.lifestyle?.familyPlans,
    profile.lifestyle?.maritalStatus,
    profile.prompts,
  ];

  const completedFields = fields.filter((value) => isFilled(value)).length;

  return Math.round((completedFields / fields.length) * 100);
};
