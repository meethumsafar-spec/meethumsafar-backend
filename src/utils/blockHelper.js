import Block from "../models/Block.js";

// All profile ids hidden from this profile (people I blocked + people who blocked me)
export const getBlockedProfileIds = async (profileId) => {
  const rows = await Block.find({
    $or: [{ blockerId: profileId }, { blockedId: profileId }],
  })
    .select("blockerId blockedId")
    .lean();

  return rows.map((row) =>
    String(row.blockerId) === String(profileId) ? row.blockedId : row.blockerId,
  );
};

export const isBlockedBetween = async (profileA, profileB) => {
  const exists = await Block.exists({
    $or: [
      { blockerId: profileA, blockedId: profileB },
      { blockerId: profileB, blockedId: profileA },
    ],
  });

  return Boolean(exists);
};