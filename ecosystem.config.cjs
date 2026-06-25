module.exports = {
  apps: [
    {
      name: 'merlin-predictions-bot',
      script: 'node',
      args: '--no-warnings --loader ts-node/esm bot.ts',
      watch: false,
      autorestart: true,
      max_memory_restart: '500M',
      env: {
        NODE_ENV: 'production',
      },
      error_file: './logs/pm2_error.log',
      out_file: './logs/pm2_out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss.SSS',
    },
  ],
};
