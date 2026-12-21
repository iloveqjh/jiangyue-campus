export declare function findProductGuideTopic<T extends { id: string }>(question: string, guide: { topics: T[] }): T | undefined
export declare function clearlyAsksProductUI(question: string): boolean
export declare function mayConsultProductGuide(question: string): boolean
export declare function suggestProductGuideTopic<T extends { id: string }>(question: string, guide: { topics: T[] }): T | undefined
