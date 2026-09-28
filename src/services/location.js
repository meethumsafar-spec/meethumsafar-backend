import axios from "axios";

const useLocationService = async (latitude, longitude) => {
    try {
        const response = await axios.get(
            "https://nominatim.openstreetmap.org/reverse",
            {
                params: {
                    format: "jsonv2",
                    lat: latitude,
                    lon: longitude,
                    zoom: 18,
                    addressdetails: 1,
                },
                headers: {
                    "User-Agent": "LoveDating/1.0",
                    Accept: "application/json",
                },
                timeout: 10000,
            },
        );

        const data = response?.data;

        if (!data || data.error) {
            return {
                status: false,
                message: "Location not found",
                data: null,
            };
        }

        const address = data.address || {};

        const shortLocation =
            address.city ||
            address.town ||
            address.village ||
            address.municipality ||
            address.suburb ||
            address.city_district ||
            address.state_district ||
            address.state ||
            address.country ||
            null;

        return {
            status: true,
            message: "Location found",
            data: {
                shortLocation,
                address,
                displayName: data.display_name || null,
            },
        };
    } catch (error) {
        return {
            status: false,
            message: "Unable to find location",
            data: null,
        };
    }
};

export default useLocationService;