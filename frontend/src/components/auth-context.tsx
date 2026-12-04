import { createContext, useContext } from 'react'
import type { AuthState } from '@/lib/auth'

export const AuthContext = createContext<AuthState>({ mode: 'local' })

export function useAuth(): AuthState {
  return useContext(AuthContext)
}
