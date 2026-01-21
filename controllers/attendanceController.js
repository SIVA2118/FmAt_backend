const Attendance = require('../models/Attendance');
const Employee = require('../models/Employee');
const { calculateDistance } = require('../utils/geoUtils');

// @desc    Check In
// @route   POST /api/attendance/check-in
// @access  Private
const checkIn = async (req, res) => {
    const userId = req.user.id;
    // req.body fields might be strings if coming from form-data
    const { latitude, longitude, device } = req.body;
    const file = req.file; // From multer

    try {
        if (!latitude || !longitude || !file) {
            return res.status(400).json({ message: 'Please provide location (lat, lng) and a photo' });
        }

        // Check if already checked in today
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);

        const existingAttendance = await Attendance.findOne({
            employeeId: userId,
            date: { $gte: startOfDay }
        });

        if (existingAttendance) {
            return res.status(400).json({ message: 'Already checked in for today' });
        }

        // Fetch Employee to get required location
        const employee = await Employee.findById(userId);

        let status = 'Present';
        let isVerified = false;

        // Location Verification Logic
        if (employee.requiredLocation && employee.requiredLocation.latitude) {
            const distance = calculateDistance(
                parseFloat(latitude),
                parseFloat(longitude),
                employee.requiredLocation.latitude,
                employee.requiredLocation.longitude
            );

            if (distance <= (employee.requiredLocation.radius || 100)) {
                isVerified = true;
            } else {
                status = 'Absent'; // "Employee not put the admin pining location... make absend"
            }
        } else {
            // If no location set by admin, what to do? 
            // Assuming default valid if not restriction set, OR absent? 
            // Prompt implies admin sets it. If not set, maybe allow? 
            // Let's mark as verified for now if no restriction exists.
            isVerified = true;
        }

        const attendance = await Attendance.create({
            employeeId: userId,
            date: new Date(),
            checkIn: new Date(),
            device: device || 'Desktop',
            checkInLocation: {
                latitude: parseFloat(latitude),
                longitude: parseFloat(longitude)
            },
            checkInPhoto: file.path,
            isLocationVerified: isVerified,
            status: status,
        });

        res.status(201).json({
            attendance,
            message: status === 'Absent' ? 'Marked Absent due to incorrect location' : 'Checked in successfully'
        });
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// @desc    Check Out
// @route   POST /api/attendance/check-out
// @access  Private
const checkOut = async (req, res) => {
    const userId = req.user.id;

    try {
        const startOfDay = new Date();
        startOfDay.setHours(0, 0, 0, 0);

        const attendance = await Attendance.findOne({
            employeeId: userId,
            date: { $gte: startOfDay }
        });

        if (!attendance) {
            return res.status(400).json({ message: 'You have not checked in today' });
        }

        if (attendance.checkOut) {
            return res.status(400).json({ message: 'Already checked out' });
        }

        attendance.checkOut = new Date();
        await attendance.save();

        res.json(attendance);

    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// @desc    Get my attendance
// @route   GET /api/attendance
// @access  Private
const getAttendance = async (req, res) => {
    try {
        const attendance = await Attendance.find({ employeeId: req.user.id }).sort({ date: -1 });
        res.json(attendance);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

// @desc    Get all attendance (Admin)
// @route   GET /api/attendance/all
// @access  Private (Admin)
const getAllAttendance = async (req, res) => {
    try {
        const attendance = await Attendance.find({}).populate('employeeId', 'name email').sort({ date: -1 });
        res.json(attendance);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
}

// @desc    Get monthly attendance sheet
// @route   GET /api/attendance/monthly
// @access  Admin
const getMonthlyAttendance = async (req, res) => {
    try {
        const { month, year } = req.query;

        if (!month || !year) {
            return res.status(400).json({ message: 'Please provide month and year' });
        }

        const startDate = new Date(year, month - 1, 1);
        const endDate = new Date(year, month, 0); // Last day of month
        endDate.setHours(23, 59, 59, 999);

        // 1. Get all active employees
        const employees = await Employee.find({ status: 'Active' }).select('name department designation _id');

        // 2. Get attendance records for the range
        const attendanceRecords = await Attendance.find({
            date: {
                $gte: startDate,
                $lte: endDate
            }
        });

        // 3. Build the map
        // Format: { employeeId: { dateString: status } }
        const attendanceMap = {};

        attendanceRecords.forEach(record => {
            const dateStr = record.date.toISOString().split('T')[0];
            const empId = record.employeeId.toString();

            if (!attendanceMap[empId]) {
                attendanceMap[empId] = {};
            }
            // If there's a record, they were Present (or whatever status logic we want)
            // We can refine this later (e.g., check 'status' field if it exists, or check-in time)
            attendanceMap[empId][dateStr] = record.status || 'Present';
        });

        // 4. Transform for frontend
        const result = employees.map(emp => {
            const empId = emp._id.toString();
            return {
                _id: emp._id,
                name: emp.name,
                department: emp.department,
                designation: emp.designation,
                attendance: attendanceMap[empId] || {}
            };
        });

        res.json(result);

    } catch (error) {
        console.error(error);
        res.status(500).json({ message: 'Server Error' });
    }
};


// @desc    Get Daily Log for Admin
// @route   GET /api/attendance/daily-log
// @access  Admin
const getDailyLog = async (req, res) => {
    try {
        const { date } = req.query;

        let startOfDay, endOfDay;

        if (date) {
            // Split YYYY-MM-DD and create date in LOCAL time
            const [year, month, day] = date.split('-').map(Number);
            startOfDay = new Date(year, month - 1, day); // Local midnight
            startOfDay.setHours(0, 0, 0, 0); // Explicitly set to 00:00 local

            endOfDay = new Date(year, month - 1, day);
            endOfDay.setHours(23, 59, 59, 999); // Local 23:59
        } else {
            startOfDay = new Date();
            startOfDay.setHours(0, 0, 0, 0);
            endOfDay = new Date();
            endOfDay.setHours(23, 59, 59, 999);
        }

        const query = {
            date: { $gte: startOfDay }
        };

        // If specific date is requested, restrict the upper bound too
        if (date) {
            query.date.$lte = endOfDay;
        }

        const records = await Attendance.find(query)
            .sort({ checkIn: -1 })
            .populate('employeeId', 'name email profileImage designation department');

        res.json(records);
    } catch (error) {
        res.status(500).json({ message: error.message });
    }
};

module.exports = {
    checkIn,
    checkOut,
    getAttendance,
    getAllAttendance,
    getMonthlyAttendance,
    getDailyLog
};
