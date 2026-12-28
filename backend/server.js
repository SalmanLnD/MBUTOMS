import dotenv from 'dotenv';
import app from './sunsetApp.js';
dotenv.config();
// Do not connect to MongoDB or start scheduled services during the sunset.
const port = process.env.PORT || 5000;
app.listen(port, () => console.log(`TOMS farewell API health probe listening on ${port}`));
