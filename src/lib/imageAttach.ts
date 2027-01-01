import { createContext } from 'react';
import type { ImageEditState } from './imageEditor';

export interface EditedImageAttachInput {
  name: string;
  imageUrl: string;
  size: number;
  editState: ImageEditState;
  baseImageUrl: string;
  baseSize: number;
}

/** Puts an edited picture into the draft. Its owner is whoever holds the composer. */
export const ImageLightboxAttachContext = createContext<((input: EditedImageAttachInput) => boolean | void) | null>(null);
