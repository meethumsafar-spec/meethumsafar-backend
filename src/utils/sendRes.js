const sendRes = (
  res,
  statusCode = 200,
  status = true,
  message = "",
  data = null
) => {
  return res.status(statusCode).json({
    status,
    message,
    data,
  });
};

export default sendRes;