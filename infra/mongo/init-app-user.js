// Creates least-privilege application user for MongoDB.
const dbName = process.env.MONGO_DB_NAME || 'agent_hub';
const appUser = process.env.MONGO_APP_USERNAME || 'agenthub_app';
const appPassword = process.env.MONGO_APP_PASSWORD;

if (!appPassword) {
  throw new Error('MONGO_APP_PASSWORD must be set before initializing MongoDB.');
}

const targetDb = db.getSiblingDB(dbName);
if (!targetDb.getUser(appUser)) {
  targetDb.createUser({
    user: appUser,
    pwd: appPassword,
    roles: [{ role: 'readWrite', db: dbName }],
  });
}
