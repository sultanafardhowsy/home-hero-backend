// Which providers customers can see and book: approved once by an admin and not
// suspended. (Whether they take new jobs right now is the separate `availability`.)
export const VISIBLE_PROVIDER = { suspended: { $ne: true }, approvalStatus: 'approved' } as const;

export const isVisibleProvider = (p: { suspended?: boolean | null; approvalStatus?: string | null } | null | undefined) =>
  !!p && !p.suspended && p.approvalStatus === 'approved';
