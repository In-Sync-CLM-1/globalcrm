import { createContext, useContext, useEffect, useState, useCallback, useRef, ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Session, User } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

interface AuthContextType {
  session: Session | null;
  user: User | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  signOut: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

/**
 * Centralized Auth Provider - Single onAuthStateChange listener for entire app
 * Eliminates duplicate auth listeners across components
 */
export function AuthProvider({ children }: AuthProviderProps) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const queryClient = useQueryClient();
  const person = useRef<string | null>(null);

  /** Nothing the last person loaded (role, contacts, figures) may be shown to the next one on the same browser. */
  const forgetLastPerson = useCallback((id: string | null) => {
    if (person.current && person.current !== id) queryClient.clear();
    person.current = id;
  }, [queryClient]);

  useEffect(() => {
    let mounted = true;

    // Get initial session
    supabase.auth.getSession().then(({ data: { session: initialSession } }) => {
      if (!mounted) return;
      forgetLastPerson(initialSession?.user?.id ?? null);
      setSession(initialSession);
      setUser(initialSession?.user ?? null);
      // Authorize the realtime websocket so RLS policies see auth.uid() during postgres_changes
      supabase.realtime.setAuth(initialSession?.access_token ?? null);
      setIsLoading(false);
    });

    // Single auth state listener for entire app
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (_event, newSession) => {
        if (!mounted) return;
        forgetLastPerson(newSession?.user?.id ?? null);
        setSession(newSession);
        setUser(newSession?.user ?? null);
        // Keep the realtime websocket in sync after refresh / sign-in / sign-out
        supabase.realtime.setAuth(newSession?.access_token ?? null);
        setIsLoading(false);
      }
    );

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [forgetLastPerson]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    setSession(null);
    setUser(null);
  }, []);

  const value: AuthContextType = {
    session,
    user,
    isLoading,
    isAuthenticated: !!session,
    signOut,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
