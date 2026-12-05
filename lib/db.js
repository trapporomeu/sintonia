// Conexão com o Postgres do Neon.
//
// A URL vem só das variáveis de ambiente que a integração Neon da Vercel cria.
// Nunca escreva credenciais aqui. Ordem de preferência:
//   DATABASE_URL   conexão com pool (a que a integração cria por padrão)
//   POSTGRES_URL   mesma conexão, nome alternativo que a integração também cria
import { neon } from '@neondatabase/serverless';

export class DbMissingError extends Error {
  constructor() {
    super('Banco de dados não configurado: a variável DATABASE_URL não existe neste ambiente.');
    this.code = 'db_missing';
  }
}

export function connectionString({ unpooled = false } = {}) {
  const env = process.env;
  const url = unpooled
    ? env.DATABASE_URL_UNPOOLED || env.POSTGRES_URL_NON_POOLING || env.DATABASE_URL || env.POSTGRES_URL
    : env.DATABASE_URL || env.POSTGRES_URL;
  return url && url.trim() ? url.trim() : null;
}

export const hasDatabase = () => connectionString() !== null;

let cached = null;
let cachedUrl = null;

/** Devolve a função `sql` do driver HTTP do Neon. Lança DbMissingError sem URL. */
export function getSql() {
  const url = connectionString();
  if (!url) throw new DbMissingError();
  if (!cached || cachedUrl !== url) {
    cached = neon(url);
    cachedUrl = url;
  }
  return cached;
}
