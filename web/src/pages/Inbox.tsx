import type { InboxClass } from '../api';

/** What each kind of reply is called on screen. */
export const CLASS_LABEL: Record<InboxClass, string> = {
  interview_invite: 'Interview',
  assessment: 'Assessment',
  offer: 'Offer',
  recruiter_question: 'Recruiter question',
  rejection: 'Rejection',
  confirmation_received: 'Received',
  verification_code: 'Verification code',
  other: 'Other',
};
