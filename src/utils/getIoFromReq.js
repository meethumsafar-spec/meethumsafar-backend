// utils/getIoFromReq.js

/**
 * Gets the Socket.io instance from the Express request object
 * @param {import('express').Request} req 
 * @returns {import('socket.io').Server}
 */
export const getIOFromReq = (req) => {
  const io = req.app.get("io");
  
  if (!io) {
    throw new Error("Socket.io instance not found on express app!");
  }
  
  return io;
};