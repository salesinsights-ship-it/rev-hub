import { v7 } from 'uuid';
/** Ids are UUIDv7 strings made by the app (time-ordered, so indexes stay compact). */
export const newId = (): string => v7();
