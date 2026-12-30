// In-process PostgreSQL for isolated integration tests only.
const {PGlite}=require('@electric-sql/pglite');
const db=new PGlite();
const pool={query:(sql,args)=>args ? db.query(sql,args) : db.exec(sql),
  async connect(){ return {query:pool.query, release(){}}; }};
global.testAccounts=require('../accounts').database(pool);
require('../server');
