import { requestStorageMutation } from "../storageClient.js";

const send = (operation, payload = {}) => requestStorageMutation({ ...payload, operation });
export const getReviewSettings = () => send("review.getSettings");
export const saveReviewSettings = settings => send("review.saveSettings", { settings });
export const getReviewContext = interviewId => send("review.getContext", { interviewId });
export const previewReviewSend = options => send("review.prepare", options);
export const startReview = options => send("review.start", options);
export const finishReview = options => send("review.finish", options);
export const applyReview = options => send("review.apply", options);
export const undoReview = options => send("review.undo", options);
export const getReviewUndoInfo = interviewId => send("review.undoInfo", { interviewId });
