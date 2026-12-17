declare global {
  namespace App {
    interface Locals {
      user: { id: number; email: string; is_admin: boolean } | null;
    }
  }
}

export {};
