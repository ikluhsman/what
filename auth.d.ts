declare module '#auth-utils' {
  interface User {
    id: number
    username: string
    isAdmin: boolean
    v: number
  }
}
export {}
