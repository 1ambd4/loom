import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import { readLanguage, storeLanguage, type Language } from "@/lib/preferences";
import { en } from "@/lib/messages/en";
import { zh, type Messages } from "@/lib/messages/zh";

const catalogs: Record<Language, Messages> = { "zh-CN": zh, en };

interface LanguageContextValue {
  language: Language;
  messages: Messages;
  setLanguage: (language: Language) => void;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: "zh-CN",
  messages: zh,
  setLanguage: () => {},
});

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [language, setLanguage] = useState(readLanguage);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  return (
    <LanguageContext.Provider
      value={{
        language,
        messages: catalogs[language],
        setLanguage(next) {
          storeLanguage(next);
          setLanguage(next);
        },
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  return useContext(LanguageContext);
}

export function useMessages() {
  return useLanguage().messages;
}
