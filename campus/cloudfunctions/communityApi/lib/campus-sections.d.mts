interface Section { title: string, text: string }
interface Ranked<T extends Section> { section: T, score: number }

export declare function rankSections<T extends Section>(question: string, sections: readonly T[]): Ranked<T>[]
export declare function asksBoardingPlace(question: string): boolean
export declare function boardingDirections<T extends Section>(question: string, ranked: Ranked<T>[]): { boarding: T, direction?: T, text: string } | undefined
export interface CredentialQuestion { documents: string[], operations: { label: string, pattern: RegExp }[] }
export declare function mentionsCredential(clause: string, document: string): boolean
export declare function credentialQuestion(question: string): CredentialQuestion | undefined
export declare function requestedAppDeliveryChannel(question: string): string | undefined
export declare function asksForOthersPrivateMessages(question: string): boolean
export declare function asksAboutReceivedPrivateReply(question: string): boolean
export declare function isExternalReplyQuery(question: string): boolean
export declare function keepsAccountOrInboxLocal(question: string): boolean
export declare function asksForOthersCourses(question: string): boolean
export declare function facilityEvidence(question: string, passages: readonly string[]): string | undefined
