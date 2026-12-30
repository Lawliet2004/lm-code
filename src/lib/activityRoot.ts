import { createContext } from 'react';

/** The folder a turn works in. Rows show the paths inside it without it. */
export const ActivityRoot = createContext<string | undefined>(undefined);
