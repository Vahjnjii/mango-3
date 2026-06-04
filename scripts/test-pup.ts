import puppeteer from 'puppeteer';
puppeteer.launch({ headless: true, args: ['--no-sandbox'] }).then(() => console.log('success')).catch(e => console.error(e));
