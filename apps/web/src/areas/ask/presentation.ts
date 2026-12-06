import { createContext, useContext } from "react";

export const AskPhoneContext = createContext(false);
export const usePhoneAsk = () => useContext(AskPhoneContext);
